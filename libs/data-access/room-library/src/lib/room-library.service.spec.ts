import { TestBed } from '@angular/core/testing';
import { ApplicationRef, signal, type WritableSignal } from '@angular/core';
import {
  type MatrixClient,
  ClientEvent,
  MatrixEventEvent,
  ReceiptType,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  MatrixError,
} from 'matrix-js-sdk';
import { EventEmitter } from 'node:events';
import { MockProvider, ngMocks } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { InviteBlockedError, RoomLibraryService } from './room-library.service';
import { PendingUnreadMarks } from './pending-unread-marks';
import { ROOM_LIBRARY_GOVERNANCE_POLICY } from './room-library-governance-policy';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { PrivacySettingsService } from '@trinity/platform-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A live-timeline event shaped like the bits messagePreview() reads.
function timelineEvent(over: {
  type?: string;
  body?: string;
  redacted?: boolean;
  decryptionFailure?: boolean;
  encrypted?: boolean;
  ts?: number;
  /** A local echo's send status. */
  status?: string;
  /** An edit attached to the message by someone else: the text it would show. */
  editedByOther?: string;
  /** The sender's own edit of the message. */
  edit?: { body: string; encrypted?: boolean; ts?: number };
}) {
  const own = { body: over.body ?? '' };
  const sender = over.edit ? '@a:hs' : '@m:hs';
  const editContent = {
    'm.new_content': { body: over.edit?.body ?? over.editedByOther },
  };
  const edit = (over.editedByOther !== undefined || over.edit) && {
    getSender: () => sender,
    getType: () => 'm.room.message',
    getTs: () => over.edit?.ts ?? 1,
    getRelation: () => ({ rel_type: 'm.replace', event_id: '$e' }),
    getContent: () => editContent,
    getOriginalContent: () => editContent,
    getClearContent: () => editContent,
    isEncrypted: () => over.edit?.encrypted ?? false,
    isRedacted: () => false,
    isState: () => false,
    status: null,
  };
  return {
    getId: () => '$e',
    getSender: () => '@a:hs',
    getTs: () => over.ts ?? 1,
    getType: () => over.type ?? 'm.room.message',
    // As the SDK does: an attached edit's m.new_content, checked or not.
    getContent: () => (edit ? edit.getContent()['m.new_content'] : own),
    getOriginalContent: () => own,
    replacingEvent: () => edit || null,
    isRedacted: () => over.redacted ?? false,
    isDecryptionFailure: () => over.decryptionFailure ?? false,
    isEncrypted: () => over.encrypted ?? false,
    isRelation: () => false,
    isState: () => false,
    status: over.status ?? null,
  };
}

/** Wait out the room list's coalescing window (`coalesceMs`); needs fake timers. */
const windowEnds = () => vi.advanceTimersByTimeAsync(100);

/** The event a `MatrixEventEvent.Decrypted` listener receives, in room `!a:hs`. */
function decryptedEvent(id: string) {
  return { getId: () => id, getRoomId: () => '!a:hs', threadRootId: undefined };
}

// Minimal fakes shaped like the bits of matrix-js-sdk that RoomLibraryService reads.
function fakeRoom(opts: {
  roomId: string;
  name: string;
  space?: boolean;
  membership?: string;
  children?: string[];
  unread?: number;
  highlight?: number;
  activity?: number;
  encrypted?: boolean;
  /** When the room's `m.room.encryption` state event was sent. */
  encryptedAt?: number;
  favourite?: boolean;
  lowPriority?: boolean;
  /** Widened past `timelineEvent`: markRead also reads an event's id and send status. */
  events?: (ReturnType<typeof timelineEvent> & {
    getId?: () => string;
    status?: string | null;
  })[];
  /** Avatar of the member the SDK offers as a stand-in for a room with ≤2 members. */
  peerAvatarMxc?: string;
  /** The room's `m.marked_unread` content, if it has any. */
  markedUnread?: { unread: boolean };
  /** The same flag under the legacy unstable type some clients still write. */
  legacyMarkedUnread?: { unread: boolean };
  /**
   * The room's threads, by timestamp: `replyTs` is the latest reply's, absent when the
   * thread has none yet, which is when the SDK's `replyToEvent` is null.
   */
  threads?: { rootTs: number; replyTs?: number }[];
  /** The room's `org.matrix.msc3401.call.member` state events. */
  callMembers?: { ts: number; content: Record<string, unknown> }[];
}) {
  return {
    roomId: opts.roomId,
    name: opts.name,
    // Mirror matrix-js-sdk's `Room.tags`; `m.favourite` and `m.lowpriority` drive the
    // favourite and low-priority flags.
    tags: {
      ...(opts.favourite ? { 'm.favourite': {} } : {}),
      ...(opts.lowPriority ? { 'm.lowpriority': {} } : {}),
    },
    isSpaceRoom: () => opts.space ?? false,
    getMyMembership: () => opts.membership ?? 'join',
    getMxcAvatarUrl: () => null,
    getAccountData: (type: string) => {
      const content =
        type === 'm.marked_unread'
          ? opts.markedUnread
          : type === 'com.famedly.marked_unread'
            ? opts.legacyMarkedUnread
            : undefined;
      return content ? { getContent: () => content } : undefined;
    },
    // Modelled honestly: the SDK hands back a stand-in member for ANY room with two or
    // fewer members, DM or not (room.js:761 bails out only above two). Returning
    // `undefined` for group rooms here would make the guard untestable — the fake, not
    // the code, would be producing the initial.
    getAvatarFallbackMember: () =>
      opts.peerAvatarMxc
        ? { getMxcAvatarUrl: () => opts.peerAvatarMxc }
        : undefined,
    getJoinedMemberCount: () => 0,
    hasEncryptionStateEvent: () => opts.encrypted ?? false,
    getUnreadNotificationCount: (type?: string) =>
      type === 'highlight' ? (opts.highlight ?? 0) : (opts.unread ?? 0),
    getLastActiveTimestamp: () => opts.activity ?? 0,
    getLastThread: () => undefined,
    getThreads: () =>
      (opts.threads ?? []).map((thread) => ({
        rootEvent: { getTs: () => thread.rootTs },
        replyToEvent:
          thread.replyTs === undefined ? null : { getTs: () => thread.replyTs },
      })),
    // Room state hangs off the live timeline (what liveRoomState() reads, and what
    // the SDK's deprecated `currentState` aliased).
    getLiveTimeline: () => ({
      getEvents: () => opts.events ?? [],
      getState: () => ({
        getStateEvents: (type: string, stateKey?: string) => {
          if (type === 'm.room.encryption' && opts.encryptedAt !== undefined) {
            return { getTs: () => opts.encryptedAt };
          }
          if (
            type === 'org.matrix.msc3401.call.member' &&
            stateKey === undefined
          ) {
            return (opts.callMembers ?? []).map((m) => ({
              getType: () => type,
              getTs: () => m.ts,
              getContent: () => m.content,
            }));
          }
          if (type === 'm.space.child' && stateKey === undefined) {
            return (opts.children ?? []).map((id) => ({
              getStateKey: () => id,
            }));
          }
          return stateKey === undefined ? [] : null;
        },
      }),
    }),
  };
}

/**
 * The fakes below implement only the slice of MatrixClient the service touches, so the
 * widening cast lives here — one visible seam — rather than being repeated, implicit,
 * at every stub site.
 */
const asClient = (fake: object): MatrixClient =>
  fake as unknown as MatrixClient;

/**
 * Provide RoomLibraryService with a MockProvider-backed MatrixClientService whose
 * `instance` getter yields `client` and whose `isInitialized` is true, matching the
 * data-holder shape the service reads. Returns both so tests can re-point `instance`.
 */
function provideRooms(
  client: object,
  sendReadReceipts = true,
): {
  svc: RoomLibraryService;
  matrix: MatrixClientService;
  activeUserId: WritableSignal<string | null>;
} {
  // Stopping a projection removes its listeners; a fake that never needed `off` gets one.
  if (!('off' in client)) Object.assign(client, { off: () => {} });
  const activeUserId = signal<string | null>(null);
  TestBed.configureTestingModule({
    providers: [
      RoomLibraryService,
      {
        provide: ROOM_LIBRARY_GOVERNANCE_POLICY,
        useValue: { authorize: vi.fn(() => ({ kind: 'allowed' as const })) },
      },
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      MockProvider(PrivacySettingsService, {
        sendReadReceipts: signal(sendReadReceipts).asReadonly(),
      }),
    ],
  });
  const matrix = TestBed.inject(MatrixClientService);
  ngMocks.stubMember(matrix, 'isInitialized', true);
  ngMocks.stubMember(matrix, 'instance', asClient(client));
  const svc = TestBed.inject(RoomLibraryService);
  return { svc, matrix, activeUserId };
}

// A projection left running keeps a real coalescing timer. When it fires inside a later test
// that has fake timers installed, the rebuild arms a fake call-expiry timer that test counts.
const running: { unsubscribe(): void }[] = [];

afterEach(() => {
  for (const projection of running.splice(0)) projection.unsubscribe();
  vi.useRealTimers();
});

// Synapse's v12 defaults with the private_chat preset.
const SERVER_POWER_LEVELS = {
  ban: 50,
  events: {
    'm.room.name': 50,
    'm.room.power_levels': 100,
    'm.room.tombstone': 150,
  },
  events_default: 0,
  invite: 0,
  state_default: 50,
  users: {},
  users_default: 0,
};
describe('RoomLibraryService', () => {
  function setup(rooms: ReturnType<typeof fakeRoom>[]) {
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => rooms,
      getCrypto: () => ({ isEncryptionEnabledInRoom: async () => false }),
      on: () => {},
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    return svc;
  }

  it('excludes spaces and non-joined rooms from the channel list', () => {
    const svc = setup([
      fakeRoom({
        roomId: '!s:hs',
        name: 'My Space',
        space: true,
        children: ['!a:hs'],
      }),
      fakeRoom({ roomId: '!a:hs', name: 'general' }),
      fakeRoom({ roomId: '!b:hs', name: 'left', membership: 'leave' }),
    ]);

    // Spaces live in the rail (SpacesService); 'left' is filtered out too.
    expect(svc.rooms().map((r) => r.id)).toEqual(['!a:hs']);
  });

  it('tags a DM room with its counterpart user id from m.direct', () => {
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [
        fakeRoom({ roomId: '!dm:hs', name: 'Bob' }),
        fakeRoom({ roomId: '!room:hs', name: 'general' }),
      ],
      getAccountData: (type: string) =>
        type === 'm.direct'
          ? { getContent: () => ({ '@bob:hs': ['!dm:hs'] }) }
          : undefined,
      on: () => {},
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());

    const byId = new Map(svc.rooms().map((r) => [r.id, r] as const));
    expect(byId.get('!dm:hs')?.directUserId).toBe('@bob:hs');
    expect(byId.get('!room:hs')?.directUserId).toBeUndefined(); // plain room
  });

  it("shows the other person's avatar for a DM that has no room avatar", () => {
    // A DM is never given an `m.room.avatar`, so reading only that state event left
    // every 1:1 conversation showing a coloured initial beside a name that had
    // resolved to the person perfectly well.
    //
    // BOTH rooms here offer a stand-in member, exactly as the SDK does for any room of
    // two or fewer; only `m.direct` separates them. That is the point — a two-person
    // named group room must keep its initial rather than wear that member's face and
    // then lose it again the moment a third person joins.
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [
        fakeRoom({
          roomId: '!dm:hs',
          name: 'Bob',
          peerAvatarMxc: 'mxc://hs/bob',
        }),
        fakeRoom({
          roomId: '!pair:hs',
          name: 'planning',
          peerAvatarMxc: 'mxc://hs/colleague',
        }),
      ],
      getAccountData: (type: string) =>
        type === 'm.direct'
          ? { getContent: () => ({ '@bob:hs': ['!dm:hs'] }) }
          : undefined,
      on: () => {},
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());

    const byId = new Map(svc.rooms().map((r) => [r.id, r] as const));
    expect(byId.get('!dm:hs')?.avatarMxc).toBe('mxc://hs/bob');
    expect(byId.get('!pair:hs')?.avatarMxc).toBeNull();
  });

  it("rebuilds the room list when a DM peer's avatar arrives late", async () => {
    vi.useFakeTimers();
    // The DM row's picture IS the peer's member, so the room list depends on member
    // state now. Those listeners are deliberately kept out of the coalesced rebuild —
    // they drive `memberRevision` alone — which left a DM peer's late-arriving profile
    // (a member-list load, say) invisible until the next sync happened along.
    // Mutable so the peer's profile can "arrive" mid-test, the way lazy member loading
    // delivers it after the room list has already been built.
    const peer: { avatarMxc?: string } = {};
    let getRoomsCalls = 0;
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => {
        getRoomsCalls++;
        return [
          fakeRoom({
            roomId: '!dm:hs',
            name: 'Bob',
            peerAvatarMxc: peer.avatarMxc,
          }),
        ];
      },
      getAccountData: (type: string) =>
        type === 'm.direct'
          ? { getContent: () => ({ '@bob:hs': ['!dm:hs'] }) }
          : undefined,
      on: (event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, handler);
      },
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    expect(svc.rooms()[0].avatarMxc).toBeNull();

    // A member event for someone we have no DM with must NOT rebuild the whole list.
    const callsBefore = getRoomsCalls;
    handlers.get(RoomStateEvent.Members)?.({}, {}, { userId: '@stranger:hs' });
    await windowEnds();
    expect(getRoomsCalls).toBe(callsBefore);

    peer.avatarMxc = 'mxc://hs/bob';
    handlers.get(RoomStateEvent.Members)?.({}, {}, { userId: '@bob:hs' });
    await windowEnds();

    expect(svc.rooms()[0].avatarMxc).toBe('mxc://hs/bob');
  });

  describe('per-sync identity (#1292)', () => {
    function setupLive() {
      const unread: Record<string, number> = { '!a:hs': 0, '!b:hs': 0 };
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [
          fakeRoom({ roomId: '!a:hs', name: 'A', unread: unread['!a:hs'] }),
          fakeRoom({ roomId: '!b:hs', name: 'B', unread: unread['!b:hs'] }),
        ],
        on: (event: string, handler: (...args: unknown[]) => void) => {
          handlers.set(event, handler);
        },
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      const sync = async () => {
        handlers.get(ClientEvent.Sync)?.();
        await Promise.resolve(); // the rebuild is coalesced into a microtask
      };
      return { svc, unread, sync };
    }
    const byId = (svc: RoomLibraryService, id: string) =>
      svc.rooms().find((r) => r.id === id);

    it('keeps the same list when a sync changes no room', async () => {
      const { svc, sync } = setupLive();
      const before = svc.rooms();

      await sync();

      // Every sidebar row and every computed over the list would otherwise redo its work.
      expect(svc.rooms()).toBe(before);
    });

    it('replaces only the summary of the room a sync changed', async () => {
      const { svc, unread, sync } = setupLive();
      const a = byId(svc, '!a:hs');
      const b = byId(svc, '!b:hs');

      unread['!a:hs'] = 2;
      await sync();

      expect(byId(svc, '!a:hs')).not.toBe(a);
      expect(byId(svc, '!a:hs')?.unreadCount).toBe(2);
      // The untouched room keeps its object, so its OnPush row skips the update.
      expect(byId(svc, '!b:hs')).toBe(b);
    });
  });

  describe('rebuilding only the rooms that changed (#1942)', () => {
    function setupMany() {
      vi.useFakeTimers();
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const activity: Record<string, number> = {
        '!a:hs': 300,
        '!b:hs': 200,
        '!c:hs': 100,
      };
      const unread: Record<string, number> = {
        '!a:hs': 0,
        '!b:hs': 0,
        '!c:hs': 0,
      };
      const built = new Set<string>();
      const calls: Record<
        string,
        { ts: number; content: Record<string, unknown> }[]
      > = {};
      const make = (id: string) => {
        const room = fakeRoom({
          roomId: id,
          name: id,
          get callMembers() {
            return calls[id];
          },
        });
        room.getLastActiveTimestamp = () => activity[id];
        // Only a summary build reads the marked-unread flag, so it counts builds.
        const accountData = room.getAccountData;
        room.getAccountData = (type: string) => {
          built.add(id);
          return accountData(type);
        };
        room.getUnreadNotificationCount = (type?: string) =>
          type === 'highlight' ? 0 : unread[id];
        return room;
      };
      let rooms = ['!a:hs', '!b:hs', '!c:hs'].map(make);
      const sync = { state: 'SYNCING' };
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => rooms,
        getSyncState: () => sync.state,
        on: (event: string, handler: (...args: unknown[]) => void) => {
          handlers.set(event, handler);
        },
        off: vi.fn(),
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      const emit = (event: string, ...args: unknown[]) =>
        handlers.get(event)?.(...args);
      const room = (id: string) => rooms.find((r) => r.roomId === id);
      return {
        svc,
        activity,
        unread,
        calls,
        sync,
        emit,
        room,
        setRooms: (ids: string[]) => {
          rooms = ids.map((id) => room(id) ?? make(id));
        },
        /** End the sync and return the rooms it rebuilt. */
        endSync: async () => {
          built.clear();
          emit(ClientEvent.Sync);
          await windowEnds();
          return [...built].sort();
        },
        timeline: (id: string) =>
          emit(RoomEvent.Timeline, timelineEvent({}), room(id), false),
        ids: () => svc.rooms().map((r) => r.id),
      };
    }

    it('rebuilds nothing on a sync that named no room', async () => {
      const { svc, endSync } = setupMany();
      const before = svc.rooms();

      expect(await endSync()).toEqual([]);
      expect(svc.rooms()).toBe(before);
    });

    it('rebuilds only the room a sync delivered events to', async () => {
      const { svc, endSync, timeline } = setupMany();
      const b = svc.rooms()[1];

      timeline('!a:hs');

      expect(await endSync()).toEqual(['!a:hs']);
      expect(svc.rooms()[1]).toBe(b);
    });

    it('rebuilds every room named across one coalescing window, once each', async () => {
      const { emit, endSync, timeline, room } = setupMany();

      emit(RoomEvent.Receipt, {}, room('!a:hs'));
      timeline('!c:hs');
      timeline('!c:hs');

      expect(await endSync()).toEqual(['!a:hs', '!c:hs']);
      // Consumed: the next sync starts clean.
      expect(await endSync()).toEqual([]);
    });

    it('moves a rebuilt room whose activity changed', async () => {
      const { activity, endSync, timeline, ids } = setupMany();

      activity['!c:hs'] = 400;
      timeline('!c:hs');
      await endSync();

      expect(ids()).toEqual(['!c:hs', '!a:hs', '!b:hs']);
    });

    it('keeps the order when a rebuilt room kept its sort key', async () => {
      const { svc, unread, emit, endSync, room, ids } = setupMany();

      unread['!b:hs'] = 3;
      emit(RoomEvent.Receipt, {}, room('!b:hs'));
      await endSync();

      expect(ids()).toEqual(['!a:hs', '!b:hs', '!c:hs']);
      expect(svc.rooms()[1].unreadCount).toBe(3);
    });

    it('picks up an unread count that changed with no event naming the room', async () => {
      const { svc, unread, endSync } = setupMany();

      unread['!c:hs'] = 4;

      expect(await endSync()).toEqual(['!c:hs']);
      expect(svc.rooms().find((r) => r.id === '!c:hs')?.unreadCount).toBe(4);
    });

    it('moves a room whose thread metadata moved its latest reply, with no timeline event', async () => {
      const { activity, endSync, ids } = setupMany();

      activity['!c:hs'] = 400;

      expect(await endSync()).toEqual(['!c:hs']);
      expect(ids()).toEqual(['!c:hs', '!a:hs', '!b:hs']);
    });

    it('picks up a member count the SDK changed after the room was rebuilt', async () => {
      const { svc, room, endSync } = setupMany();
      const c = room('!c:hs');
      if (c) c.getJoinedMemberCount = () => 7;

      expect(await endSync()).toEqual(['!c:hs']);
      expect(svc.rooms().find((r) => r.id === '!c:hs')?.memberCount).toBe(7);
    });

    it('rebuilds every room when account data such as m.direct changes', async () => {
      const { emit, endSync } = setupMany();

      emit(ClientEvent.AccountData, { getType: () => 'm.direct' });

      expect(await endSync()).toEqual(['!a:hs', '!b:hs', '!c:hs']);
    });

    it('rebuilds every room when the sync state changes', async () => {
      const { sync, endSync } = setupMany();

      sync.state = 'CATCHUP';

      expect(await endSync()).toEqual(['!a:hs', '!b:hs', '!c:hs']);
    });

    it('rebuilds every room when a room is upgraded', async () => {
      const { emit, endSync } = setupMany();

      emit(
        RoomStateEvent.Events,
        { getType: () => 'm.room.tombstone', getRoomId: () => '!a:hs' },
        { roomId: '!a:hs' },
      );

      expect(await endSync()).toEqual(['!a:hs', '!b:hs', '!c:hs']);
    });

    it('shows and clears the call marker when call membership changes, with no other event', async () => {
      const { svc, calls, emit, endSync } = setupMany();
      const memberEvent = {
        getType: () => 'org.matrix.msc3401.call.member',
        getRoomId: () => '!a:hs',
      };
      const marked = () =>
        svc.rooms().find((r) => r.id === '!a:hs')?.callActive;

      calls['!a:hs'] = [
        { ts: Date.now(), content: { expires_ts: Date.now() + 1e6 } },
      ];
      emit(RoomStateEvent.Events, memberEvent, { roomId: '!a:hs' });
      expect(await endSync()).toEqual(['!a:hs']);
      expect(marked()).toBe(true);

      calls['!a:hs'] = [{ ts: Date.now(), content: {} }];
      emit(RoomStateEvent.Events, memberEvent, { roomId: '!a:hs' });
      await endSync();
      expect(marked()).toBe(false);
    });

    it('rebuilds every room when an event names no room', async () => {
      const { emit, endSync } = setupMany();

      emit(MatrixEventEvent.Replaced, { getRoomId: () => undefined });

      expect(await endSync()).toEqual(['!a:hs', '!b:hs', '!c:hs']);
    });

    it('drops a room that left and adds one that joined', async () => {
      const { activity, setRooms, emit, endSync, ids } = setupMany();

      activity['!d:hs'] = 50;
      setRooms(['!a:hs', '!c:hs', '!d:hs']);
      emit(ClientEvent.Room);
      await endSync();

      expect(ids()).toEqual(['!a:hs', '!c:hs', '!d:hs']);
    });
  });

  it('re-reads a room once history pages into a live timeline replaced since its row was built', async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const room = fakeRoom({ roomId: '!r:hs', name: 'R' });
    const { getState } = room.getLiveTimeline();
    let timeline = {
      getEvents: () => [timelineEvent({ body: 'before' })],
      getState,
    };
    room.getLiveTimeline = () => timeline;
    let reads = 0;
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => {
        reads++;
        return [room];
      },
      on: (event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, handler);
      },
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    const preview = () => svc.rooms()[0].lastMessage;
    const pageIn = async () => {
      handlers.get(RoomEvent.Timeline)?.({}, room, true);
      await windowEnds();
    };
    expect(preview()).not.toBe('');

    // Rewound: the list rebuilds on the sync while the new timeline is still empty.
    const paged: ReturnType<typeof timelineEvent>[] = [];
    timeline = { getEvents: () => paged, getState };
    handlers.get(RoomEvent.TimelineReset)?.(room);
    handlers.get(ClientEvent.Sync)?.();
    await Promise.resolve();
    expect(preview()).toBe('');

    paged.push(timelineEvent({ body: 'after' }));
    await pageIn();
    expect(preview()).not.toBe('');

    // Older history paged into a timeline the row was built from changes nothing it shows.
    const before = reads;
    await pageIn();
    expect(reads).toBe(before);
  });

  describe('call in progress', () => {
    const live = {
      ts: Date.now(),
      content: { expires_ts: Date.now() + 3.6e6 },
    };

    it('is set by a live call member', () => {
      const svc = setup([
        fakeRoom({ roomId: '!r:hs', name: 'R', callMembers: [live] }),
      ]);

      expect(svc.rooms()[0].callActive).toBe(true);
    });

    it('is not set by only expired or left members, or no call state', () => {
      const svc = setup([
        fakeRoom({
          roomId: '!a:hs',
          name: 'A',
          callMembers: [
            { ts: 1, content: { expires_ts: 2 } },
            { ts: 1, content: {} },
          ],
        }),
        fakeRoom({ roomId: '!b:hs', name: 'B' }),
      ]);

      expect(svc.rooms().map((r) => r.callActive)).toEqual([false, false]);
    });

    it('re-arms while a membership stays live, and leaves no timer behind', async () => {
      vi.useFakeTimers();
      const now = Date.now();
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [
          fakeRoom({
            roomId: '!r:hs',
            name: 'R',
            callMembers: [
              { ts: now, content: { expires_ts: now + 5_000 } },
              { ts: now, content: { expires_ts: now + 2 ** 33 } },
            ],
          }),
        ],
        on: () => {},
        off: () => {},
      };
      const { svc } = provideRooms(client);
      const subscription = svc.runProjection().subscribe();
      await windowEnds();
      expect(svc.rooms()[0].callActive).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      // The far expiry is past setTimeout's range; the clamped timer only re-arms.
      await vi.advanceTimersByTimeAsync(5_001 + 100);
      expect(svc.rooms()[0].callActive).toBe(true);
      expect(vi.getTimerCount()).toBe(1);

      subscription.unsubscribe();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('drops the timer of a room with a live call that is left', async () => {
      vi.useFakeTimers();
      const now = Date.now();
      const handlers: [string, (...args: unknown[]) => void][] = [];
      let rooms = [
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          callMembers: [{ ts: now, content: { expires_ts: now + 60_000 } }],
        }),
        fakeRoom({ roomId: '!s:hs', name: 'S' }),
      ];
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => rooms,
        on: (event: string, handler: (...args: unknown[]) => void) => {
          handlers.push([event, handler]);
        },
        off: () => {},
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      await windowEnds();
      expect(vi.getTimerCount()).toBe(1);

      rooms = [rooms[1]];
      for (const [event, handler] of handlers) {
        if (event === RoomEvent.MyMembership) handler(rooms[0], 'leave');
      }
      await windowEnds();
      expect(svc.rooms().map((r) => r.id)).toEqual(['!s:hs']);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('re-reads the row once its only membership expires', async () => {
      vi.useFakeTimers();
      const now = Date.now();
      const svc = setup([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          callMembers: [{ ts: now, content: { expires_ts: now + 5_000 } }],
        }),
      ]);
      expect(svc.rooms()[0].callActive).toBe(true);

      await vi.advanceTimersByTimeAsync(5_001 + 100);
      expect(svc.rooms()[0].callActive).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('marked unread', () => {
    it('reads the flag as unread even with nothing new in the room', () => {
      // The whole point: the read receipt does not move, so the server's counts stay at
      // zero and this flag is the only thing saying the room still wants attention.
      const svc = setup([
        fakeRoom({
          roomId: '!flagged:hs',
          name: 'Flagged',
          markedUnread: { unread: true },
        }),
        fakeRoom({ roomId: '!plain:hs', name: 'Plain' }),
      ]);

      const byId = new Map(svc.rooms().map((r) => [r.id, r] as const));
      expect(byId.get('!flagged:hs')).toMatchObject({
        markedUnread: true,
        hasUnread: true,
        unreadCount: 0,
      });
      expect(byId.get('!plain:hs')).toMatchObject({
        markedUnread: false,
        hasUnread: false,
      });
    });

    it('reads the legacy unstable event type other clients still write', () => {
      const svc = setup([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          legacyMarkedUnread: { unread: true },
        }),
      ]);

      expect(svc.rooms()[0].markedUnread).toBe(true);
    });

    /** A client that records account-data writes and can hold rooms per account. */
    function setupWritable(rooms: ReturnType<typeof fakeRoom>[]) {
      const setRoomAccountData = vi.fn(() => Promise.resolve({}));
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => rooms,
        getRoom: (id: string) => rooms.find((r) => r.roomId === id),
        setRoomAccountData,
        // Several listeners share an event (the projection and PendingUnreadMarks); fan out.
        on: (event: string, handler: (...args: unknown[]) => void) => {
          const previous = handlers.get(event);
          handlers.set(
            event,
            previous
              ? (...args: unknown[]) => {
                  previous(...args);
                  handler(...args);
                }
              : handler,
          );
        },
      };
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const { svc, matrix } = provideRooms(client);
      ngMocks.stubMember(matrix, 'accountIds', signal(['@me:hs']).asReadonly());
      ngMocks.stubMember(matrix, 'clientFor', (() => client) as never);
      running.push(svc.runProjection().subscribe());
      return { svc, client, setRoomAccountData, handlers };
    }

    it('writes the STABLE event type when flagging a room', async () => {
      // Both types are read, but only the stable one is written — writing the legacy
      // prefix would spread it further rather than letting it die out.
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);

      await firstValueFrom(svc.setMarkedUnread('!r:hs', true));

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        {
          unread: true,
        },
      );
    });

    it('shows the flag before the server confirms it', async () => {
      // `setRoomAccountData` is a bare PUT with no local echo and `Room.accountData` is
      // only written from /sync, so a post-write refresh alone re-reads the OLD value —
      // the row would not change until the sync echo arrived, and the click would look
      // like it did nothing.
      const { svc } = setupWritable([fakeRoom({ roomId: '!r:hs', name: 'R' })]);
      expect(svc.rooms()[0].markedUnread).toBe(false);

      await firstValueFrom(svc.setMarkedUnread('!r:hs', true));

      expect(svc.rooms()[0]).toMatchObject({
        markedUnread: true,
        hasUnread: true,
      });
    });

    it('puts the row back when the write is rejected', async () => {
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);
      setRoomAccountData.mockRejectedValue(new Error('offline'));

      await expect(
        firstValueFrom(svc.setMarkedUnread('!r:hs', true)),
      ).rejects.toThrow('offline');

      expect(svc.rooms()[0].markedUnread).toBe(false);
    });

    it('hands ownership back to the server once /sync agrees', async () => {
      // The optimistic value must not shadow the account indefinitely: once the synced
      // room says the same thing, the overlay is dropped so a change made on another
      // device is not fought by a stale local guess.
      const room = fakeRoom({ roomId: '!r:hs', name: 'R' });
      const { svc, handlers } = setupWritable([room]);
      await firstValueFrom(svc.setMarkedUnread('!r:hs', true));

      // The sync echo lands: the room itself now says flagged, matching the overlay.
      room.getAccountData = (type: string) =>
        type === 'm.marked_unread'
          ? { getContent: () => ({ unread: true }) }
          : undefined;
      handlers.get(RoomEvent.AccountData)?.({}, room);
      expect(svc.rooms()[0].markedUnread).toBe(true);

      // Another device clears it. With the overlay dropped, the server wins.
      room.getAccountData = () => undefined;
      handlers.get(RoomEvent.AccountData)?.({}, room);
      await vi.waitFor(() => expect(svc.rooms()[0].markedUnread).toBe(false));
    });

    it('still clears the flag when the room has nothing to acknowledge', async () => {
      // The clear runs BEFORE markRead's early return for a room with no ackable event.
      // A flagged empty room marked read must stop being flagged; ordering it after the
      // return would leave the only way out of the flag not working on an empty room.
      const room = fakeRoom({
        roomId: '!r:hs',
        name: 'R',
        markedUnread: { unread: true },
      });
      const setRoomAccountData = vi.fn(() => Promise.resolve({}));
      const sendReadReceipt = vi.fn(() => Promise.resolve({}));
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [room],
        getRoom: () => room,
        setRoomAccountData,
        sendReadReceipt,
        on: () => {},
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());

      await firstValueFrom(svc.markRead('!r:hs'));

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        { unread: false },
      );
      expect(sendReadReceipt).not.toHaveBeenCalled(); // nothing to ack
    });

    it('sweeps every account and writes only where the flag is set', async () => {
      // A merged mixed-account row can be flagged on either side; clearing only the
      // active account would leave it flagged with no way for the user to fix it. The
      // guard is what keeps this cheap enough to call on every room open.
      const mine = fakeRoom({ roomId: '!r:hs', name: 'R' });
      const theirs = fakeRoom({
        roomId: '!r:hs',
        name: 'R',
        markedUnread: { unread: true },
      });
      const write = { mine: vi.fn(), theirs: vi.fn() };
      const clients: Record<string, object> = {
        '@me:hs': {
          getRooms: () => [mine],
          getRoom: () => mine,
          setRoomAccountData: write.mine.mockReturnValue(Promise.resolve({})),
          on: () => {},
          off: () => {},
        },
        '@other:hs': {
          getRooms: () => [theirs],
          getRoom: () => theirs,
          setRoomAccountData: write.theirs.mockReturnValue(Promise.resolve({})),
          on: () => {},
          off: () => {},
        },
      };
      const { svc, matrix } = provideRooms(clients['@me:hs']);
      ngMocks.stubMember(
        matrix,
        'accountIds',
        signal(['@me:hs', '@other:hs']).asReadonly(),
      );
      ngMocks.stubMember(
        matrix,
        'clientFor',
        ((id: string) => clients[id]) as never,
      );
      running.push(svc.runProjection().subscribe());

      await firstValueFrom(svc.clearMarkedUnread('!r:hs'));

      expect(write.theirs).toHaveBeenCalledWith('!r:hs', 'm.marked_unread', {
        unread: false,
      });
      expect(write.mine).not.toHaveBeenCalled(); // it was never flagged there
    });

    it('clears in-flight flags on every account that set one', async () => {
      // Marking a merged row writes to each account. Neither echo has landed when the room
      // opens, and both flags must still be cleared.
      const write = { mine: vi.fn(), theirs: vi.fn() };
      const room = (): ReturnType<typeof fakeRoom> =>
        fakeRoom({ roomId: '!r:hs', name: 'R' });
      const mine = room();
      const theirs = room();
      const clients: Record<string, object> = {
        '@me:hs': {
          getRooms: () => [mine],
          getRoom: () => mine,
          setRoomAccountData: write.mine.mockResolvedValue({}),
          on: () => {},
          off: () => {},
        },
        '@other:hs': {
          getRooms: () => [theirs],
          getRoom: () => theirs,
          setRoomAccountData: write.theirs.mockResolvedValue({}),
          on: () => {},
          off: () => {},
        },
      };
      const { svc, matrix } = provideRooms(clients['@me:hs']);
      ngMocks.stubMember(
        matrix,
        'accountIds',
        signal(['@me:hs', '@other:hs']).asReadonly(),
      );
      ngMocks.stubMember(
        matrix,
        'clientFor',
        ((id: string) => clients[id]) as never,
      );
      running.push(svc.runProjection().subscribe());
      await firstValueFrom(svc.setMarkedUnread('!r:hs', true, '@me:hs'));
      await firstValueFrom(svc.setMarkedUnread('!r:hs', true, '@other:hs'));
      write.mine.mockClear();
      write.theirs.mockClear();

      await firstValueFrom(svc.clearMarkedUnread('!r:hs'));

      for (const sent of [write.mine, write.theirs]) {
        expect(sent).toHaveBeenCalledWith('!r:hs', 'm.marked_unread', {
          unread: false,
        });
      }
    });

    it('does not erase a room’s real unread count while a write is in flight', async () => {
      // Un-flagging a room that genuinely has unread messages must leave it unread —
      // the overlay speaks only for the flag, not for the notification count.
      const { svc } = setupWritable([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          unread: 3,
          markedUnread: { unread: true },
        }),
      ]);

      await firstValueFrom(svc.setMarkedUnread('!r:hs', false));

      expect(svc.rooms()[0]).toMatchObject({
        markedUnread: false,
        unreadCount: 3,
        hasUnread: true,
      });
    });

    it('keeps two rooms’ pending writes apart', async () => {
      const { svc } = setupWritable([
        fakeRoom({ roomId: '!a:hs', name: 'A' }),
        fakeRoom({ roomId: '!b:hs', name: 'B' }),
      ]);

      await firstValueFrom(svc.setMarkedUnread('!a:hs', true));
      await firstValueFrom(svc.setMarkedUnread('!b:hs', true));

      const byId = new Map(svc.rooms().map((r) => [r.id, r] as const));
      expect(byId.get('!a:hs')?.markedUnread).toBe(true);
      expect(byId.get('!b:hs')?.markedUnread).toBe(true);
    });

    it('refuses to flag when the owning account has no client', async () => {
      // Reporting success for a write that never happened would leave the sidebar
      // showing a flag the account does not hold.
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [],
        on: () => {},
      };
      const { svc, matrix } = provideRooms(client);
      ngMocks.stubMember(matrix, 'clientFor', (() => null) as never);
      running.push(svc.runProjection().subscribe());

      await expect(
        firstValueFrom(svc.setMarkedUnread('!r:hs', true, '@nobody:hs')),
      ).rejects.toThrow('Not signed in.');
    });

    it('clears cold by writing false rather than redacting', async () => {
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          markedUnread: { unread: true },
        }),
      ]);

      const command = svc.clearMarkedUnread('!r:hs');

      expect(setRoomAccountData).not.toHaveBeenCalled();
      await firstValueFrom(command);

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        {
          unread: false,
        },
      );
    });

    it('spends no write clearing a room that is not flagged', async () => {
      // clearMarkedUnread runs on every room open, so an unconditional write would put
      // an account-data round trip behind every click in the room list.
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);

      await firstValueFrom(svc.clearMarkedUnread('!r:hs'));

      expect(setRoomAccountData).not.toHaveBeenCalled();
    });

    it('clears a flag whose /sync echo has not arrived yet', async () => {
      // Mark as unread, then open the room before the echo: the row showed the flag, so
      // opening it must still clear it on the server.
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);
      await firstValueFrom(svc.setMarkedUnread('!r:hs', true));
      setRoomAccountData.mockClear();

      await firstValueFrom(svc.clearMarkedUnread('!r:hs'));

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        { unread: false },
      );
    });

    it("sends one room's writes in order", async () => {
      // Mark then open at once: a clear that overtook the mark would leave the server
      // flagged and the row showing read.
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);
      let finishMark!: () => void;
      setRoomAccountData.mockImplementationOnce(
        () =>
          new Promise<object>((resolve) => (finishMark = () => resolve({}))),
      );

      const mark = firstValueFrom(svc.setMarkedUnread('!r:hs', true));
      const clear = firstValueFrom(svc.setMarkedUnread('!r:hs', false));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(setRoomAccountData).toHaveBeenCalledTimes(1);

      finishMark();
      await Promise.all([mark, clear]);
      expect(setRoomAccountData).toHaveBeenNthCalledWith(
        1,
        '!r:hs',
        'm.marked_unread',
        { unread: true },
      );
      expect(setRoomAccountData).toHaveBeenNthCalledWith(
        2,
        '!r:hs',
        'm.marked_unread',
        { unread: false },
      );
    });

    it('rolls a failed write back even after its caller unsubscribed', async () => {
      // forkJoin drops the other accounts' writes when one fails; theirs still finish.
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);
      let failWrite!: () => void;
      setRoomAccountData.mockImplementationOnce(
        () =>
          new Promise<object>(
            (_resolve, reject) => (failWrite = () => reject(new Error('x'))),
          ),
      );

      svc.setMarkedUnread('!r:hs', true).subscribe().unsubscribe();
      expect(svc.rooms()[0].markedUnread).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      failWrite();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(svc.rooms()[0].markedUnread).toBe(false);
    });

    it('keeps a queued mark while an older write for the room finishes', async () => {
      // Mark, clear, mark: the first write landing must not retire the third's mark, or a
      // sync would drop it and the row would flicker as the queued writes land.
      const room = fakeRoom({ roomId: '!r:hs', name: 'R' });
      const { svc, client, setRoomAccountData, handlers } = setupWritable([
        room,
      ]);
      const finishers: (() => void)[] = [];
      setRoomAccountData.mockImplementation(
        () =>
          new Promise<object>((resolve) => finishers.push(() => resolve({}))),
      );

      for (const unread of [true, false, true]) {
        svc.setMarkedUnread('!r:hs', unread).subscribe();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      finishers[0](); // the first mark lands; the clear starts
      await new Promise((resolve) => setTimeout(resolve, 0));
      room.getAccountData = (type: string) =>
        type === 'm.marked_unread'
          ? { getContent: () => ({ unread: true }) }
          : undefined;
      handlers.get(ClientEvent.Sync)?.('SYNCING');

      expect(
        TestBed.inject(PendingUnreadMarks).get(asClient(client), '!r:hs'),
      ).toBe(true);
    });

    it('keeps a clear queued behind a mark until the server confirms it', async () => {
      // The mark's echo may still be on its way, so the room showing the old "read" when
      // the clear resolves proves nothing; retiring the clear would let that echo flash.
      const { svc, client, setRoomAccountData } = setupWritable([
        fakeRoom({ roomId: '!r:hs', name: 'R' }),
      ]);
      const finishers: (() => void)[] = [];
      setRoomAccountData.mockImplementation(
        () =>
          new Promise<object>((resolve) => finishers.push(() => resolve({}))),
      );

      const mark = firstValueFrom(svc.setMarkedUnread('!r:hs', true));
      const clear = firstValueFrom(svc.setMarkedUnread('!r:hs', false));
      await new Promise((resolve) => setTimeout(resolve, 0));
      finishers[0]();
      await mark;
      await new Promise((resolve) => setTimeout(resolve, 0));
      finishers[1]();
      await clear;

      expect(
        TestBed.inject(PendingUnreadMarks).get(asClient(client), '!r:hs'),
      ).toBe(false);
    });

    it('does not rebuild the list in the middle of the echo', async () => {
      // The echo arrives while /sync is applied; the sync's own rebuild picks the row up.
      const room = fakeRoom({ roomId: '!r:hs', name: 'R' });
      const { svc, client, handlers } = setupWritable([room]);
      await firstValueFrom(svc.setMarkedUnread('!r:hs', true));
      const getRooms = vi.spyOn(client, 'getRooms');

      room.getAccountData = (type: string) =>
        type === 'm.marked_unread'
          ? { getContent: () => ({ unread: true }) }
          : undefined;
      handlers.get(RoomEvent.AccountData)?.({}, room);

      expect(getRooms).not.toHaveBeenCalled();
    });

    it("forgets a non-active account's mark once its echo lands", async () => {
      // No projection shows @other, so only @other's own echo can retire the mark. Left
      // behind, it would paint a flag another device has since cleared once @other is active.
      const theirsOpts: Parameters<typeof fakeRoom>[0] = {
        roomId: '!r:hs',
        name: 'R',
      };
      const theirs = fakeRoom(theirsOpts);
      const mine = Object.assign(new EventEmitter(), {
        getRooms: () => [],
        getRoom: () => null,
        setRoomAccountData: vi.fn().mockResolvedValue({}),
      });
      const other = Object.assign(new EventEmitter(), {
        getRooms: () => [theirs],
        getRoom: () => theirs,
        setRoomAccountData: vi.fn().mockResolvedValue({}),
      });
      const { svc, matrix, activeUserId } = provideRooms(mine);
      ngMocks.stubMember(matrix, 'clientFor', ((id: string) =>
        id === '@other:hs' ? other : mine) as never);
      activeUserId.set('@me:hs');
      running.push(svc.runProjection().subscribe());
      TestBed.inject(ApplicationRef).tick();

      await firstValueFrom(svc.setMarkedUnread('!r:hs', true, '@other:hs'));
      const marks = TestBed.inject(PendingUnreadMarks);
      expect(marks.get(asClient(other), '!r:hs')).toBe(true);
      theirsOpts.markedUnread = { unread: true };
      other.emit(RoomEvent.AccountData, {}, theirs); // the echo
      theirsOpts.markedUnread = { unread: false }; // cleared on another device

      ngMocks.stubMember(matrix, 'instance', asClient(other));
      activeUserId.set('@other:hs');
      TestBed.inject(ApplicationRef).tick();

      expect(svc.rooms()).toEqual([
        expect.objectContaining({ id: '!r:hs', markedUnread: false }),
      ]);
    });

    it('clears a flag set elsewhere after its own clear was still pending', async () => {
      // An earlier clear's pending false can outlive its echo; a later flag from another
      // device must still be cleared when the room opens.
      const flagged = fakeRoom({
        roomId: '!r:hs',
        name: 'R',
        markedUnread: { unread: true },
      });
      const { svc, setRoomAccountData } = setupWritable([flagged]);
      await firstValueFrom(svc.setMarkedUnread('!r:hs', false));
      setRoomAccountData.mockClear();

      await firstValueFrom(svc.clearMarkedUnread('!r:hs'));

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        { unread: false },
      );
    });

    it('clears nothing, without throwing, for a room the client does not hold', async () => {
      // A linked room can be the open one before sync delivers it: opening it clears the
      // flag, and there is no Room to read, let alone write to.
      const { svc, setRoomAccountData } = setupWritable([]);

      await expect(
        firstValueFrom(svc.clearMarkedUnread('!pending:hs')),
      ).resolves.toBeUndefined();

      expect(setRoomAccountData).not.toHaveBeenCalled();
    });

    it('surfaces clear failures to the subscriber', async () => {
      const { svc, setRoomAccountData } = setupWritable([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          markedUnread: { unread: true },
        }),
      ]);
      setRoomAccountData.mockRejectedValueOnce(new Error('write failed'));

      await expect(
        firstValueFrom(svc.clearMarkedUnread('!r:hs')),
      ).rejects.toThrow('write failed');
    });

    it('drops the flag when the room is marked read from its menu', async () => {
      // Otherwise the two controls contradict each other: the row would be acked and
      // still flagged, so it would keep reading as unread with no way out but opening it.
      const room = {
        ...fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          markedUnread: { unread: true },
          // markRead walks back for the newest CONFIRMED event, so this one needs the
          // id and status fields the shared timelineEvent helper does not carry.
          events: [
            {
              ...timelineEvent({ body: 'hi' }),
              getId: () => '$e1',
              status: null,
            },
          ],
        }),
      };
      const setRoomAccountData = vi.fn(() => Promise.resolve({}));
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [room],
        getRoom: () => room,
        setRoomAccountData,
        setRoomReadMarkers: vi.fn(() => Promise.resolve({})),
        sendReadReceipt: vi.fn(() => Promise.resolve({})),
        on: () => {},
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());

      await firstValueFrom(svc.markRead('!r:hs'));

      expect(setRoomAccountData).toHaveBeenCalledWith(
        '!r:hs',
        'm.marked_unread',
        { unread: false },
      );
    });

    it('rebuilds when the flag changes on another device', async () => {
      vi.useFakeTimers();
      // Room account data is what carries the flag between devices, and nothing in the
      // app listened to it before this — so a room flagged elsewhere would not have
      // surfaced until some unrelated event happened to rebuild the list.
      const room = fakeRoom({ roomId: '!r:hs', name: 'R' });
      const handlers = new Map<string, () => void>();
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [room],
        on: (event: string, handler: () => void) => {
          handlers.set(event, handler);
        },
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      expect(svc.rooms()[0].markedUnread).toBe(false);

      room.getAccountData = (type: string) =>
        type === 'm.marked_unread'
          ? { getContent: () => ({ unread: true }) }
          : undefined;
      handlers.get(RoomEvent.AccountData)?.();
      await windowEnds();

      expect(svc.rooms()[0].markedUnread).toBe(true);
    });

    it('treats {unread: false} as cleared, which is how it is cleared', () => {
      // Other clients clear the flag by writing false rather than redacting the event,
      // so the presence of the event cannot be what counts.
      const svc = setup([
        fakeRoom({
          roomId: '!r:hs',
          name: 'R',
          markedUnread: { unread: false },
        }),
      ]);

      expect(svc.rooms()[0]).toMatchObject({
        markedUnread: false,
        hasUnread: false,
      });
    });
  });

  it('orders rooms by recent activity and maps unread counts', () => {
    const svc = setup([
      fakeRoom({ roomId: '!old:hs', name: 'old', activity: 100 }),
      fakeRoom({
        roomId: '!new:hs',
        name: 'new',
        activity: 300,
        unread: 3,
        highlight: 1,
      }),
      fakeRoom({ roomId: '!mid:hs', name: 'mid', activity: 200 }),
    ]);

    expect(svc.rooms().map((r) => r.id)).toEqual([
      '!new:hs',
      '!mid:hs',
      '!old:hs',
    ]);
    const [newest, mid] = svc.rooms();
    expect(newest).toMatchObject({
      unreadCount: 3,
      highlightCount: 1,
      hasUnread: true,
    });
    expect(mid.hasUnread).toBe(false);
  });

  describe('thread activity', () => {
    // With `threadSupport` on, a thread reply lives in its thread's timeline, so the
    // main timeline's last event (`getLastActiveTimestamp`) never sees it.
    it('moves a room up when a thread reply is its newest activity', () => {
      const svc = setup([
        fakeRoom({ roomId: '!a:hs', name: 'A', activity: 200 }),
        fakeRoom({
          roomId: '!b:hs',
          name: 'B',
          activity: 100,
          threads: [{ rootTs: 50, replyTs: 300 }],
        }),
      ]);

      expect(svc.rooms().map((r) => r.id)).toEqual(['!b:hs', '!a:hs']);
      expect(svc.rooms()[0].activityTs).toBe(300);
    });

    it('takes the newest of several threads, and a reply-less thread by its root', () => {
      const svc = setup([
        fakeRoom({
          roomId: '!a:hs',
          name: 'A',
          activity: 100,
          threads: [{ rootTs: 50, replyTs: 150 }, { rootTs: 400 }],
        }),
      ]);

      expect(svc.rooms()[0].activityTs).toBe(400);
    });

    it('keeps the main timeline time when it is newer than every thread', () => {
      const svc = setup([
        fakeRoom({
          roomId: '!a:hs',
          name: 'A',
          activity: 500,
          threads: [{ rootTs: 50, replyTs: 300 }],
        }),
      ]);

      expect(svc.rooms()[0].activityTs).toBe(500);
    });

    it('reorders on the next sync after a thread reply arrives', async () => {
      const threads: { rootTs: number; replyTs?: number }[] = [];
      const handlers = new Map<string, (...args: unknown[]) => void>();
      const client = {
        baseUrl: 'https://hs.example',
        getRooms: () => [
          fakeRoom({ roomId: '!a:hs', name: 'A', activity: 200 }),
          fakeRoom({ roomId: '!b:hs', name: 'B', activity: 100, threads }),
        ],
        on: (event: string, cb: (...args: unknown[]) => void) =>
          handlers.set(event, cb),
        off: vi.fn(),
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      expect(svc.rooms().map((r) => r.id)).toEqual(['!a:hs', '!b:hs']);

      // The SDK files the reply into B's thread while it processes the sync response (the
      // thread's timeline event reaches the client naming B), then emits Sync.
      threads.push({ rootTs: 50, replyTs: 300 });
      handlers.get(RoomEvent.Timeline)?.({}, { roomId: '!b:hs' }, false);
      handlers.get(ClientEvent.Sync)?.();
      await Promise.resolve();

      expect(svc.rooms().map((r) => r.id)).toEqual(['!b:hs', '!a:hs']);
    });
  });

  it('marks a room read by acking its latest confirmed event', async () => {
    const latest = { getId: () => '$latest', status: null };
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [{ getId: () => '$old', status: null }, latest],
        getState: () => undefined,
      }),
      getLastThread: () => undefined,
    };
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const setRoomReadMarkers = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => room,
      sendReadReceipt,
      setRoomReadMarkers,
      on: () => {},
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.markRead('!r:hs'));

    expect(setRoomReadMarkers).toHaveBeenCalledWith('!r:hs', '$latest');
    expect(sendReadReceipt).toHaveBeenCalledWith(
      latest,
      ReceiptType.Read,
      true,
    );
  });

  it('acks a newer thread reply for the whole room, so thread notifications clear too', async () => {
    const latest = { getId: () => '$latest', getTs: () => 100, status: null };
    const reply = { getId: () => '$reply', getTs: () => 200, status: null };
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [latest],
        getState: () => undefined,
      }),
      getLastThread: () => ({
        events: [reply, { getId: () => '$echo', status: 'sending' }],
      }),
    };
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const setRoomReadMarkers = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => room,
      sendReadReceipt,
      setRoomReadMarkers,
      on: () => {},
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.markRead('!r:hs'));

    expect(setRoomReadMarkers).toHaveBeenCalledWith('!r:hs', '$latest');
    expect(sendReadReceipt).toHaveBeenCalledWith(reply, ReceiptType.Read, true);
    // The reply's time is its sender's word, so the main timeline is acked on its own too.
    expect(sendReadReceipt).toHaveBeenCalledWith(latest, ReceiptType.Read);
  });

  it('acks the main timeline alone when the last thread reply is older', async () => {
    const latest = { getId: () => '$latest', getTs: () => 200, status: null };
    const reply = { getId: () => '$reply', getTs: () => 100, status: null };
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [latest],
        getState: () => undefined,
      }),
      getLastThread: () => ({ events: [reply] }),
    };
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => room,
      sendReadReceipt,
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      on: () => {},
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.markRead('!r:hs'));

    expect(sendReadReceipt).toHaveBeenCalledExactlyOnceWith(
      latest,
      ReceiptType.Read,
      true,
    );
  });

  it('acks privately when read receipts are turned off', async () => {
    const latest = { getId: () => '$latest', status: null };
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [latest],
        getState: () => undefined,
      }),
      getLastThread: () => undefined,
    };
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => room,
      sendReadReceipt,
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      on: () => {},
    };
    const { svc } = provideRooms(client, false); // sendReadReceipts off

    await firstValueFrom(svc.markRead('!r:hs'));

    // Private receipt clears the badge without disclosing the read to others.
    expect(sendReadReceipt).toHaveBeenCalledWith(
      latest,
      ReceiptType.ReadPrivate,
      true,
    );
  });

  it('skips a pending local-echo tail and acks the newest confirmed event', async () => {
    const confirmed = { getId: () => '$confirmed', status: null };
    const room = {
      getLiveTimeline: () => ({
        getEvents: () => [
          confirmed,
          { getId: () => '$echo', status: 'sending' },
        ],
        getState: () => undefined,
      }),
      getLastThread: () => undefined,
    };
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => room,
      sendReadReceipt,
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      on: () => {},
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.markRead('!r:hs'));

    expect(sendReadReceipt).toHaveBeenCalledWith(
      confirmed,
      ReceiptType.Read,
      true,
    );
  });

  it('is a no-op for an unknown or empty room', async () => {
    const sendReadReceipt = vi.fn().mockResolvedValue({});
    const client = {
      baseUrl: 'https://hs',
      getRooms: () => [],
      getRoom: () => undefined, // unknown room
      sendReadReceipt,
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      on: () => {},
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.markRead('!missing:hs'));

    expect(sendReadReceipt).not.toHaveBeenCalled();
  });

  it('re-projects onto the newly-active account when the active account switches', () => {
    const clientA = {
      baseUrl: 'https://a.hs',
      getRooms: () => [fakeRoom({ roomId: '!a:hs', name: 'A room' })],
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix, activeUserId } = provideRooms(clientA);
    activeUserId.set('@a:hs');
    running.push(svc.runProjection().subscribe()); // wired to account A
    TestBed.inject(ApplicationRef).tick(); // effect's first run: still A → no-op
    expect(svc.rooms().map((r) => r.id)).toEqual(['!a:hs']);
    clientA.off.mockClear();

    // Switch: the active client becomes B; the reproject effect re-wires on the tick.
    const clientB = {
      baseUrl: 'https://b.hs',
      getRooms: () => [fakeRoom({ roomId: '!b:hs', name: 'B room' })],
      on: vi.fn(),
      off: vi.fn(),
    };
    ngMocks.stubMember(matrix, 'instance', asClient(clientB));
    activeUserId.set('@b:hs');
    TestBed.inject(ApplicationRef).tick();

    expect(clientA.off).toHaveBeenCalled(); // detached from A
    expect(clientB.on).toHaveBeenCalled(); // attached to B
    expect(svc.rooms().map((r) => r.id)).toEqual(['!b:hs']); // now B's rooms
  });

  it('derives an uppercase initial without the leading sigil', () => {
    const svc = setup([fakeRoom({ roomId: '!a:hs', name: '#general' })]);
    expect(svc.rooms()[0].initial).toBe('G');
  });

  it('previews the most recent message and skips non-message events', async () => {
    const svc = setup([
      fakeRoom({
        roomId: '!a:hs',
        name: 'general',
        events: [
          timelineEvent({ body: 'older message' }),
          timelineEvent({ body: 'newest message' }),
          // A trailing state event must not be picked as the preview.
          timelineEvent({ type: 'm.room.member', body: 'joined' }),
        ],
      }),
    ]);
    // Shown once the crypto store says the room is not encrypted.
    await vi.waitFor(() =>
      expect(svc.rooms()[0].lastMessage).toBe('newest message'),
    );
  });

  it('flags a message that arrived unencrypted in an encrypted room and still previews its text', () => {
    const svc = setup([
      fakeRoom({
        roomId: '!e:hs',
        name: 'secret',
        encrypted: true,
        events: [timelineEvent({ body: 'hello' })],
      }),
      fakeRoom({
        roomId: '!s:hs',
        name: 'sealed',
        encrypted: true,
        events: [timelineEvent({ body: 'see you', encrypted: true })],
      }),
    ]);
    const byId = Object.fromEntries(
      svc.rooms().map((r) => [r.id, [r.lastMessage, r.lastMessageMark]]),
    );
    expect(byId['!e:hs']).toEqual(['hello', 'unencrypted']);
    expect(byId['!s:hs']).toEqual(['see you', null]);
  });

  it("previews what the sender wrote, not someone else's edit of it", async () => {
    const svc = setup([
      fakeRoom({
        roomId: '!a:hs',
        name: 'general',
        events: [
          timelineEvent({ body: 'what I said', editedByOther: 'forged' }),
        ],
      }),
    ]);
    await vi.waitFor(() =>
      expect(svc.rooms()[0].lastMessage).toBe('what I said'),
    );
  });

  it('marks a message from before the room turned encryption on with the quieter history mark', () => {
    const svc = setup([
      fakeRoom({
        roomId: '!e:hs',
        name: 'secret',
        encrypted: true,
        encryptedAt: 100,
        events: [timelineEvent({ body: 'old news', ts: 50 })],
      }),
    ]);
    expect(svc.rooms()[0].lastMessage).toBe('old news');
    expect(svc.rooms()[0].lastMessageMark).toBe('unencrypted-history');
  });

  describe('for an edited last message in an encrypted room', () => {
    const preview = (event: ReturnType<typeof timelineEvent>) => {
      const [row] = setup([
        fakeRoom({
          roomId: '!e:hs',
          name: 'secret',
          encrypted: true,
          encryptedAt: 100,
          events: [event],
        }),
      ]).rooms();
      return [row.lastMessage, row.lastMessageMark];
    };

    it('previews and marks the clear edit, judged by its own date', () => {
      expect(
        preview(
          timelineEvent({
            body: 'draft',
            ts: 50,
            edit: { body: 'final', ts: 200 },
          }),
        ),
      ).toEqual(['final', 'unencrypted']);
    });

    it('leaves the encrypted original, unmarked, over its ignored clear edit', () => {
      expect(
        preview(
          timelineEvent({
            body: 'sealed',
            encrypted: true,
            ts: 200,
            edit: { body: 'forged', ts: 300 },
          }),
        ),
      ).toEqual(['sealed', null]);
    });

    it('previews an encrypted edit of a clear original unmarked', () => {
      expect(
        preview(
          timelineEvent({
            body: 'draft',
            ts: 200,
            edit: { body: 'final', encrypted: true, ts: 300 },
          }),
        ),
      ).toEqual(['final', null]);
    });
  });

  it('leaves redactions and local echoes in an encrypted room unmarked', () => {
    const svc = setup([
      fakeRoom({
        roomId: '!r:hs',
        name: 'redacted',
        encrypted: true,
        events: [timelineEvent({ body: 'gone', redacted: true })],
      }),
      fakeRoom({
        roomId: '!l:hs',
        name: 'echo',
        encrypted: true,
        events: [timelineEvent({ body: 'sending', status: 'sending' })],
      }),
    ]);
    const byId = Object.fromEntries(
      svc.rooms().map((r) => [r.id, [r.lastMessage, r.lastMessageMark]]),
    );
    expect(byId['!r:hs']).toEqual(['(message deleted)', null]);
    expect(byId['!l:hs']).toEqual(['sending', null]);
  });

  it("previews a room by the crypto store's answer once it has one", async () => {
    vi.useFakeTimers();
    let answer: (encrypted: boolean) => void = () => undefined;
    const isEncryptionEnabledInRoom = vi.fn(
      (roomId: string) =>
        new Promise<boolean>((resolve) => {
          if (roomId === '!c:hs') answer = resolve;
          else resolve(false);
        }),
    );
    const { svc } = provideRooms({
      baseUrl: 'https://hs.example',
      getRooms: () => [
        fakeRoom({
          roomId: '!c:hs',
          name: 'stored',
          activity: 3,
          events: [timelineEvent({ body: 'hello' })],
        }),
        fakeRoom({
          roomId: '!p:hs',
          name: 'public',
          activity: 2,
          events: [timelineEvent({ body: 'hello all' })],
        }),
        fakeRoom({
          roomId: '!e:hs',
          name: 'state',
          activity: 1,
          encrypted: true,
        }),
      ],
      getCrypto: () => ({ isEncryptionEnabledInRoom }),
      on: () => {},
    });
    running.push(svc.runProjection().subscribe());
    const room = (id: string) => svc.rooms().find((r) => r.id === id);

    expect(room('!c:hs')?.lastMessage).toBe('');
    // The unanswered room holds the batch only until the cap; the answered one then shows.
    await vi.advanceTimersByTimeAsync(1600);
    expect(room('!p:hs')?.lastMessage).toBe('hello all');
    expect(room('!p:hs')?.encrypted).toBe(false);
    // Unanswered still: no preview yet.
    expect(room('!c:hs')?.lastMessage).toBe('');

    answer(true);
    await vi.waitFor(() => expect(room('!c:hs')?.encrypted).toBe(true));
    expect(room('!c:hs')?.lastMessage).toBe('hello');
    expect(room('!c:hs')?.lastMessageMark).toBe('unencrypted');
    expect(room('!p:hs')?.lastMessageMark).toBeNull();
    // A room whose state says it is encrypted needs no store read.
    expect(
      isEncryptionEnabledInRoom.mock.calls.map(([id]) => id).sort(),
    ).toEqual(['!c:hs', '!p:hs']);
  });

  it('rebuilds once after the crypto store answers for many unanswered rooms', async () => {
    vi.useFakeTimers();
    const resolvers: ((encrypted: boolean) => void)[] = [];
    const rooms = Array.from({ length: 5 }, (_, i) =>
      fakeRoom({ roomId: `!r${i}:hs`, name: `room ${i}`, activity: i }),
    );
    const getRooms = vi.fn(() => rooms);
    const { svc } = provideRooms({
      baseUrl: 'https://hs.example',
      getRooms,
      getCrypto: () => ({
        isEncryptionEnabledInRoom: () =>
          new Promise<boolean>((resolve) => resolvers.push(resolve)),
      }),
      on: () => {},
    });
    running.push(svc.runProjection().subscribe());
    const initial = getRooms.mock.calls.length;

    // Answers land one at a time, each after the previous rebuild could have run.
    for (const resolve of resolvers) {
      resolve(true);
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(100);

    expect(svc.rooms().every((r) => r.encrypted)).toBe(true);
    expect(getRooms.mock.calls.length - initial).toBe(1);
  });

  it('rebuilds at most twice when one probe never settles, once at the cap and once when the straggler lands', async () => {
    vi.useFakeTimers();
    const landed: ((encrypted: boolean) => void)[] = [];
    const rooms = Array.from({ length: 4 }, (_, i) =>
      fakeRoom({ roomId: `!r${i}:hs`, name: `room ${i}`, activity: i }),
    );
    const getRooms = vi.fn(() => rooms);
    const { svc } = provideRooms({
      baseUrl: 'https://hs.example',
      getRooms,
      getCrypto: () => ({
        isEncryptionEnabledInRoom: (id: string) =>
          id === '!r0:hs'
            ? new Promise<boolean>((resolve) => landed.push(resolve))
            : Promise.resolve(true),
      }),
      on: () => {},
    });
    running.push(svc.runProjection().subscribe());
    const initial = getRooms.mock.calls.length;

    await vi.advanceTimersByTimeAsync(1600);
    expect(svc.rooms().filter((r) => r.encrypted)).toHaveLength(3);

    landed[0](true);
    await vi.advanceTimersByTimeAsync(110);

    expect(svc.rooms().every((r) => r.encrypted)).toBe(true);
    expect(getRooms.mock.calls.length - initial).toBeLessThanOrEqual(2);
  });

  it('schedules no rebuild when the active account switched before the answers landed', async () => {
    vi.useFakeTimers();
    const landed: ((encrypted: boolean) => void)[] = [];
    const getRoomsA = vi.fn(() => [fakeRoom({ roomId: '!a:hs', name: 'A' })]);
    const clientA = {
      baseUrl: 'https://a.hs',
      getRooms: getRoomsA,
      getCrypto: () => ({
        isEncryptionEnabledInRoom: () =>
          new Promise<boolean>((resolve) => landed.push(resolve)),
      }),
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix, activeUserId } = provideRooms(clientA);
    activeUserId.set('@a:hs');
    running.push(svc.runProjection().subscribe());
    TestBed.inject(ApplicationRef).tick();
    const getRoomsB = vi.fn(() => []);
    ngMocks.stubMember(
      matrix,
      'instance',
      asClient({
        baseUrl: 'https://b.hs',
        getRooms: getRoomsB,
        on: vi.fn(),
        off: vi.fn(),
      }),
    );
    activeUserId.set('@b:hs');
    TestBed.inject(ApplicationRef).tick();
    const before = getRoomsB.mock.calls.length;

    landed.forEach((resolve) => resolve(true));
    await vi.advanceTimersByTimeAsync(100);

    expect(getRoomsB.mock.calls.length).toBe(before);
  });

  it('flags a message that arrived in clear as unencrypted when there is no crypto store', () => {
    const { svc } = provideRooms({
      baseUrl: 'https://hs.example',
      getRooms: () => [
        fakeRoom({
          roomId: '!p:hs',
          name: 'plain',
          events: [timelineEvent({ body: 'hello' })],
        }),
      ],
      on: () => {},
    });
    running.push(svc.runProjection().subscribe());

    expect(svc.rooms()[0]?.lastMessage).toBe('hello');
    expect(svc.rooms()[0]?.lastMessageMark).toBe('unencrypted');
    expect(svc.rooms()[0]?.encrypted).toBe(false);
  });

  it('falls back to an empty preview when a room has no messages', () => {
    const svc = setup([fakeRoom({ roomId: '!a:hs', name: 'quiet' })]);
    expect(svc.rooms()[0].lastMessage).toBe('');
  });

  it('flags rooms with encryption enabled', () => {
    const svc = setup([
      fakeRoom({ roomId: '!e:hs', name: 'secret', encrypted: true }),
      fakeRoom({ roomId: '!p:hs', name: 'public' }),
    ]);
    const byId = Object.fromEntries(
      svc.rooms().map((r) => [r.id, r.encrypted]),
    );
    expect(byId['!e:hs']).toBe(true);
    expect(byId['!p:hs']).toBe(false);
  });

  it('flags a room the crypto store has as encrypted when its state lacks the event', async () => {
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [
        fakeRoom({ roomId: '!e:hs', name: 'secret' }),
        fakeRoom({ roomId: '!p:hs', name: 'public' }),
      ],
      getCrypto: () => ({
        isEncryptionEnabledInRoom: (roomId: string) =>
          Promise.resolve(roomId === '!e:hs'),
      }),
      on: () => {},
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());

    await vi.waitFor(() =>
      expect(svc.rooms().find((r) => r.id === '!e:hs')?.encrypted).toBe(true),
    );
    expect(svc.rooms().find((r) => r.id === '!p:hs')?.encrypted).toBe(false);
  });

  it('keeps the lock the room state gives when the crypto store fails to answer', async () => {
    vi.useFakeTimers();
    const isEncryptionEnabledInRoom = vi.fn(() =>
      Promise.reject(new Error('store unavailable')),
    );
    const getRooms = vi.fn(() => [
      fakeRoom({
        roomId: '!p:hs',
        name: 'plain',
        events: [timelineEvent({ body: 'hello' })],
      }),
    ]);
    const { svc } = provideRooms({
      baseUrl: 'https://hs.example',
      getRooms,
      getCrypto: () => ({ isEncryptionEnabledInRoom }),
      on: () => {},
    });
    running.push(svc.runProjection().subscribe());
    const builds = getRooms.mock.calls.length;

    await vi.waitFor(() =>
      expect(isEncryptionEnabledInRoom).toHaveBeenCalledWith('!p:hs'),
    );
    // Past the probe cap and the coalescing window, so a rebuild the failure caused would land.
    await vi.advanceTimersByTimeAsync(2000);
    expect(svc.rooms()[0]?.encrypted).toBe(false);
    // Unanswered: the message that arrived in clear shows no preview.
    expect(svc.rooms()[0]?.lastMessage).toBe('');
    expect(getRooms.mock.calls.length).toBe(builds);
  });

  it('rebuilds the list once for the crypto store answers, and not at all for rooms whose state already shows the lock', async () => {
    vi.useFakeTimers();
    const run = async (stateEncrypted: boolean, stored: boolean) => {
      TestBed.resetTestingModule();
      const rooms = Array.from({ length: 20 }, (_, i) =>
        fakeRoom({
          roomId: `!r${i}:hs`,
          name: `r${i}`,
          encrypted: stateEncrypted,
        }),
      );
      const getRooms = vi.fn(() => rooms);
      const { svc } = provideRooms({
        baseUrl: 'https://hs.example',
        getRooms,
        getCrypto: () => ({
          isEncryptionEnabledInRoom: () => Promise.resolve(stored),
        }),
        on: () => {},
      });
      running.push(svc.runProjection().subscribe());
      const initial = getRooms.mock.calls.length;
      await vi.advanceTimersByTimeAsync(100);
      expect(
        svc.rooms().every((r) => r.encrypted === (stateEncrypted || stored)),
      ).toBe(true);
      return getRooms.mock.calls.length - initial;
    };

    expect(await run(true, true)).toBe(0);
    expect(await run(false, true)).toBe(1);
    // An unencrypted answer settles the preview, so it rebuilds too.
    expect(await run(false, false)).toBe(1);
  });

  it('flags a room carrying the m.favourite tag as favourite', () => {
    const svc = setup([
      fakeRoom({ roomId: '!f:hs', name: 'starred', favourite: true }),
      fakeRoom({ roomId: '!p:hs', name: 'plain' }),
    ]);
    const byId = Object.fromEntries(
      svc.rooms().map((r) => [r.id, r.favourite]),
    );
    expect(byId['!f:hs']).toBe(true);
    expect(byId['!p:hs']).toBe(false);
  });

  it('floats a favourite room above a more recently active non-favourite one', () => {
    const svc = setup([
      // Most recently active, but not favourited.
      fakeRoom({ roomId: '!new:hs', name: 'zulu', activity: 500 }),
      // Older, but favourited — favourite-first beats activityTs.
      fakeRoom({
        roomId: '!fav:hs',
        name: 'alpha',
        activity: 100,
        favourite: true,
      }),
      fakeRoom({ roomId: '!old:hs', name: 'bravo', activity: 50 }),
    ]);
    expect(svc.rooms().map((r) => r.id)).toEqual([
      '!fav:hs',
      '!new:hs',
      '!old:hs',
    ]);
  });

  it('falls back to name when two favourite rooms tie on activity', () => {
    const svc = setup([
      fakeRoom({
        roomId: '!z:hs',
        name: 'zulu',
        activity: 100,
        favourite: true,
      }),
      fakeRoom({
        roomId: '!a:hs',
        name: 'alpha',
        activity: 100,
        favourite: true,
      }),
    ]);
    expect(svc.rooms().map((r) => r.id)).toEqual(['!a:hs', '!z:hs']);
  });

  it('rewires onto a new client after re-login instead of freezing', () => {
    const makeClient = (rooms: ReturnType<typeof fakeRoom>[]) => ({
      baseUrl: 'https://hs.example',
      getRooms: () => rooms,
      on: vi.fn(),
      off: vi.fn(),
    });
    const clientA = makeClient([fakeRoom({ roomId: '!a:hs', name: 'A' })]);
    const clientB = makeClient([fakeRoom({ roomId: '!b:hs', name: 'B' })]);
    const { svc, matrix } = provideRooms(clientA);

    running.push(svc.runProjection().subscribe());
    expect(svc.rooms().map((r) => r.id)).toEqual(['!a:hs']);

    // Simulate logout→login: MatrixClientService swaps in a fresh client.
    ngMocks.stubMember(matrix, 'instance', asClient(clientB));
    running.push(svc.runProjection().subscribe());

    expect(svc.rooms().map((r) => r.id)).toEqual(['!b:hs']); // not frozen on A
    expect(clientA.off).toHaveBeenCalled(); // old listeners detached
    expect(clientB.on).toHaveBeenCalled(); // new client wired
  });

  it('refreshes the unread count when a sync event updates it', async () => {
    // A mutable "room" so the fake client can report a bumped unread count on
    // the next refresh, the same way a real Room's counters change in place.
    const unread = { count: 2 };
    const room = fakeRoom({ roomId: '!a:hs', name: 'a' });
    room.getUnreadNotificationCount = (type?: string) =>
      type === 'highlight' ? 0 : unread.count;
    const handlers = new Map<string, () => void>();
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [room],
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    expect(svc.rooms()[0]?.unreadCount).toBe(2);

    unread.count = 9; // e.g. a new message arrives
    handlers.get(ClientEvent.Sync)?.(); // sync fires; refresh is coalesced onto a microtask
    await Promise.resolve();

    expect(svc.rooms()[0]?.unreadCount).toBe(9);
  });

  it('refreshes unread on MatrixEventEvent.Decrypted (encrypted message decrypts late)', async () => {
    const unread = { count: 0 };
    const room = {
      ...fakeRoom({ roomId: '!a:hs', name: 'a' }),
      hasUserReadEvent: () => false,
    };
    room.getUnreadNotificationCount = (type?: string) =>
      type === 'highlight' ? 0 : unread.count;
    const handlers = new Map<string, (event?: unknown) => void>();
    const client = {
      baseUrl: 'https://hs.example',
      getUserId: () => '@me:hs',
      getRoom: () => room,
      getRooms: () => [room],
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    expect(svc.rooms()[0]?.unreadCount).toBe(0);

    // The count only settles once the ciphertext decrypts, which fires Decrypted
    // (not a fresh Sync) — relying on Sync alone would drop the increment.
    unread.count = 1;
    handlers.get(MatrixEventEvent.Decrypted)?.(decryptedEvent('$new'));
    await vi.waitFor(() => expect(svc.rooms()[0]?.unreadCount).toBe(1));
  });

  describe('when an event decrypts', () => {
    function decryptionSetup(read: readonly string[]) {
      vi.useFakeTimers();
      const events = ['$old', '$older-message', '$latest'].map((id) => ({
        ...timelineEvent({ body: id }),
        getId: () => id,
      }));
      const room = {
        ...fakeRoom({ roomId: '!a:hs', name: 'a', events }),
        hasUserReadEvent: (_userId: string, eventId: string) =>
          read.includes(eventId),
        // Every thread here has read everything, so only the room's receipt can say unread.
        getThread: () => ({ hasUserReadEvent: () => true }),
      };
      const handlers = new Map<string, (...args: unknown[]) => void>();
      let builds = 0;
      const client = {
        baseUrl: 'https://hs.example',
        getUserId: () => '@me:hs',
        getRoom: (id: string) => (id === '!a:hs' ? room : null),
        getRooms: () => {
          builds++;
          return [room];
        },
        on: (event: string, cb: (...args: unknown[]) => void) =>
          handlers.set(event, cb),
        off: vi.fn(),
      };
      const { svc } = provideRooms(client);
      running.push(svc.runProjection().subscribe());
      const decrypt = async (
        id: string,
        thread?: { threadRootId: string; isThreadRoot: boolean },
      ): Promise<number> => {
        const before = builds;
        handlers.get(MatrixEventEvent.Decrypted)?.({
          ...decryptedEvent(id),
          ...thread,
        });
        await vi.advanceTimersByTimeAsync(200);
        return builds - before;
      };
      return { decrypt };
    }

    it('does not rebuild for a read event older than the preview, as when scrolling back', async () => {
      const { decrypt } = decryptionSetup([
        '$old',
        '$older-message',
        '$latest',
      ]);
      expect(await decrypt('$old')).toBe(0);
    });

    it('rebuilds for an unread event, whose decryption raises the count', async () => {
      const { decrypt } = decryptionSetup(['$old']);
      expect(await decrypt('$older-message')).toBe(1);
    });

    it('rebuilds for the event the preview shows, even once read', async () => {
      const { decrypt } = decryptionSetup([
        '$old',
        '$older-message',
        '$latest',
      ]);
      expect(await decrypt('$latest')).toBe(1);
    });

    it("reads a thread root against the room's receipt, as the SDK counts it", async () => {
      const { decrypt } = decryptionSetup(['$old', '$latest']);
      expect(
        await decrypt('$older-message', {
          threadRootId: '$older-message',
          isThreadRoot: true,
        }),
      ).toBe(1);
    });

    it("reads a thread reply against its thread's receipt", async () => {
      const { decrypt } = decryptionSetup(['$old', '$latest']);
      expect(
        await decrypt('$older-message', {
          threadRootId: '$root',
          isThreadRoot: false,
        }),
      ).toBe(0);
    });
  });

  it('rebuilds on MatrixEventEvent.Replaced, which fires once a cancelled edit is unwound', async () => {
    vi.useFakeTimers();
    const events = [
      timelineEvent({ body: 'server text' }),
      timelineEvent({ body: '* refused text' }),
    ];
    const room = fakeRoom({ roomId: '!a:hs', name: 'a', events });
    const handlers = new Map<string, () => void>();
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [room],
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    await vi.waitFor(() =>
      expect(svc.rooms()[0]?.lastMessage).toBe('* refused text'),
    );

    events.pop();
    handlers.get(MatrixEventEvent.Replaced)?.();
    await windowEnds();

    expect(svc.rooms()[0]?.lastMessage).toBe('server text');
  });

  it('lists a room added to the synced list with its unread count', async () => {
    vi.useFakeTimers();
    let currentRooms = [fakeRoom({ roomId: '!a:hs', name: 'a', unread: 2 })];
    const handlers = new Map<string, () => void>();
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => currentRooms,
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    expect(svc.rooms()[0]?.unreadCount).toBe(2);

    currentRooms = [
      ...currentRooms,
      fakeRoom({ roomId: '!b:hs', name: 'b', unread: 5 }),
    ];
    handlers.get(ClientEvent.Room)?.();
    await windowEnds();

    expect(svc.rooms().map((r) => [r.id, r.unreadCount])).toEqual([
      ['!a:hs', 2],
      ['!b:hs', 5],
    ]);
  });

  it('ignores a repeat connect() for the same client', () => {
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => [],
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);

    running.push(svc.runProjection().subscribe());
    const wiredCalls = client.on.mock.calls.length;
    running.push(svc.runProjection().subscribe());

    expect(client.on.mock.calls.length).toBe(wiredCalls); // no double-wiring
  });
});

// Write paths: createRoom / createDirectMessage / inviteUser. User lookup belongs to
// Identity rather than Room Library. The
// read model is driven by sync listeners (covered above), so these assert the SDK
// calls + the `m.direct` merge only.
describe('RoomLibraryService writes', () => {
  // `direct` seeds the `m.direct` account-data map; `joinedRooms` are the rooms a
  // DM-reuse lookup can resolve (with their membership).
  function setupWrites(opts?: {
    direct?: Record<string, string[]>;
    joinedRooms?: Record<string, string>; // roomId -> membership
  }) {
    const createRoom = vi.fn().mockResolvedValue({ room_id: '!new:hs' });
    const getStateEvent = vi.fn().mockResolvedValue(SERVER_POWER_LEVELS);
    const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$pl' });
    const invite = vi.fn().mockResolvedValue({});
    const setAccountData = vi.fn().mockResolvedValue({});
    const searchUserDirectory = vi.fn().mockResolvedValue({
      results: [
        { user_id: '@bob:hs', display_name: 'Bob', avatar_url: 'mxc://a/b' },
        { user_id: '@eve:hs' }, // no display name / avatar
      ],
    });
    const membershipById = opts?.joinedRooms ?? {};
    const getRoomIdForAlias = vi
      .fn()
      .mockResolvedValue({ room_id: '!aliased:hs' });
    const leave = vi.fn().mockResolvedValue({});
    const client = {
      getUserId: () => '@me:hs',
      getRooms: () => [],
      getRoom: (id: string) =>
        membershipById[id]
          ? { getMyMembership: () => membershipById[id] }
          : null,
      getAccountData: (type: string) =>
        type === 'm.direct'
          ? { getContent: () => opts?.direct ?? {} }
          : undefined,
      createRoom,
      getStateEvent,
      sendStateEvent,
      invite,
      setAccountData,
      searchUserDirectory,
      getRoomIdForAlias,
      leave,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix } = provideRooms(client);
    return {
      svc,
      matrix,
      client,
      createRoom,
      getStateEvent,
      sendStateEvent,
      invite,
      setAccountData,
      searchUserDirectory,
      getRoomIdForAlias,
      leave,
    };
  }

  it('resolveRoomId passes a room id through without a lookup', async () => {
    const { svc, getRoomIdForAlias } = setupWrites();
    expect(await firstValueFrom(svc.resolveRoomId('!r:hs'))).toBe('!r:hs');
    expect(getRoomIdForAlias).not.toHaveBeenCalled();
  });

  it('resolveRoomId looks up a room alias on the homeserver', async () => {
    const { svc, getRoomIdForAlias } = setupWrites();
    expect(await firstValueFrom(svc.resolveRoomId('#general:hs'))).toBe(
      '!aliased:hs',
    );
    expect(getRoomIdForAlias).toHaveBeenCalledWith('#general:hs');
  });

  it('createRoom creates an encrypted, invite-only room and resolves its id', async () => {
    const { svc, createRoom } = setupWrites();

    const id = await firstValueFrom(svc.createRoom({ name: '  general  ' }));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'general', // trimmed
        visibility: 'private',
        preset: 'private_chat',
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
  });

  it("opens a new room's calls to members, keeping the server's power levels", async () => {
    const { svc, createRoom, getStateEvent, sendStateEvent } = setupWrites();

    await firstValueFrom(svc.createRoom({ name: 'general' }));

    expect(createRoom.mock.calls[0][0]).not.toHaveProperty(
      'power_level_content_override',
    );
    await vi.waitFor(() =>
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!new:hs',
        'm.room.power_levels',
        {
          ...SERVER_POWER_LEVELS,
          events: {
            ...SERVER_POWER_LEVELS.events,
            'org.matrix.msc3401.call.member': 0,
          },
        },
        '',
      ),
    );
    expect(getStateEvent).toHaveBeenCalledWith(
      '!new:hs',
      'm.room.power_levels',
      '',
    );
    expect(SERVER_POWER_LEVELS.events).not.toHaveProperty(
      'org.matrix.msc3401.call.member',
    );
  });

  it.each(['read', 'write'])(
    'creates the room even when the power level %s fails',
    async (step) => {
      const { svc, getStateEvent, sendStateEvent } = setupWrites();
      (step === 'read' ? getStateEvent : sendStateEvent).mockRejectedValue(
        new Error('M_FORBIDDEN'),
      );

      await expect(
        firstValueFrom(svc.createRoom({ name: 'general' })),
      ).resolves.toBe('!new:hs');
      await new Promise((resolve) => setTimeout(resolve));
    },
  );

  it('merges into the synced power levels without changing them', async () => {
    const { svc, client, getStateEvent, sendStateEvent } = setupWrites();
    const synced = structuredClone(SERVER_POWER_LEVELS);
    Object.assign(client, {
      getRoom: (id: string) =>
        id === '!new:hs'
          ? {
              getLiveTimeline: () => ({
                getState: () => ({
                  getStateEvents: () => ({ getContent: () => synced }),
                }),
              }),
            }
          : null,
    });

    await firstValueFrom(svc.createRoom({ name: 'general' }));

    await vi.waitFor(() =>
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!new:hs',
        'm.room.power_levels',
        {
          ...SERVER_POWER_LEVELS,
          events: {
            ...SERVER_POWER_LEVELS.events,
            'org.matrix.msc3401.call.member': 0,
          },
        },
        '',
      ),
    );
    expect(getStateEvent).not.toHaveBeenCalled();
    expect(synced).toEqual(SERVER_POWER_LEVELS);
  });

  it('creates the room even when reading power levels throws at once', async () => {
    const { svc, getStateEvent } = setupWrites();
    getStateEvent.mockImplementation(() => {
      throw new Error('not ready');
    });

    await expect(
      firstValueFrom(svc.createRoom({ name: 'general' })),
    ).resolves.toBe('!new:hs');
  });

  it('leaves power levels that already let members join calls', async () => {
    const { svc, getStateEvent, sendStateEvent } = setupWrites();
    getStateEvent.mockResolvedValue({
      ...SERVER_POWER_LEVELS,
      events: { 'org.matrix.msc3401.call.member': 0 },
    });

    await firstValueFrom(svc.createRoom({ name: 'general' }));
    await vi.waitFor(() => expect(getStateEvent).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));

    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('leave is cold and leaves the room on subscribe', async () => {
    const { svc, leave } = setupWrites();

    const action = svc.leave('!r:hs');
    expect(leave).not.toHaveBeenCalled(); // cold — nothing until subscribed

    await firstValueFrom(action);
    expect(leave).toHaveBeenCalledWith('!r:hs');
  });

  it('leave surfaces a homeserver failure to the subscriber', async () => {
    const { svc, leave } = setupWrites();
    leave.mockRejectedValue(new Error('M_FORBIDDEN'));

    await expect(firstValueFrom(svc.leave('!r:hs'))).rejects.toThrow(
      'M_FORBIDDEN',
    );
  });

  it('createDirectMessage creates an encrypted DM and records it in m.direct', async () => {
    const { svc, createRoom, setAccountData } = setupWrites();

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        is_direct: true,
        invite: ['@bob:hs'],
        preset: 'trusted_private_chat',
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
    // The new room is merged into m.direct under the invitee.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@bob:hs': ['!new:hs'],
    });
  });

  it('createDirectMessage reuses a joined DM and writes nothing', async () => {
    const { svc, createRoom, setAccountData } = setupWrites({
      direct: { '@bob:hs': ['!existing:hs'] },
      joinedRooms: { '!existing:hs': 'join' },
    });

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!existing:hs');
    expect(createRoom).not.toHaveBeenCalled();
    expect(setAccountData).not.toHaveBeenCalled();
  });

  it('createDirectMessage ignores a left DM and creates + appends a new one', async () => {
    const { svc, createRoom, setAccountData } = setupWrites({
      direct: { '@bob:hs': ['!left:hs'] },
      joinedRooms: { '!left:hs': 'leave' },
    });

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalled();
    // The new room is appended; the stale (left) id is preserved in the map.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@bob:hs': ['!left:hs', '!new:hs'],
    });
  });

  it('createDirectMessage merges against m.direct re-read after createRoom (no lost update)', async () => {
    // m.direct starts empty; a concurrent device records a DM with someone else
    // *while* createRoom is in flight. Because the write re-reads the freshest
    // map (not a pre-createRoom snapshot), that entry must survive the PUT.
    const directMap: Record<string, string[]> = {};
    const setAccountData = vi.fn().mockResolvedValue({});
    const createRoom = vi.fn().mockImplementation(async () => {
      directMap['@carol:hs'] = ['!carol-dm:hs']; // arrives mid-flight via sync
      return { room_id: '!new:hs' };
    });
    const client = {
      getRooms: () => [],
      getRoom: () => null,
      getAccountData: (type: string) =>
        type === 'm.direct' ? { getContent: () => directMap } : undefined,
      createRoom,
      setAccountData,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    // The PUT keeps the concurrent entry and adds the new DM — nothing clobbered.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@carol:hs': ['!carol-dm:hs'],
      '@bob:hs': ['!new:hs'],
    });
  });

  it('createDirectMessage rejects an invalid user id without creating', async () => {
    const { svc, createRoom } = setupWrites();

    await expect(
      firstValueFrom(svc.createDirectMessage('not-a-mxid')),
    ).rejects.toThrow();
    expect(createRoom).not.toHaveBeenCalled();
  });

  it('inviteUser invites the user to the room (works for spaces too)', async () => {
    const { svc, invite } = setupWrites();

    await firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs'));

    expect(invite).toHaveBeenCalledWith('!r:hs', '@bob:hs');
  });

  describe('inviteHistory', () => {
    const roomWith = (encrypted: boolean, visibility: string) => ({
      hasEncryptionStateEvent: () => encrypted,
      getHistoryVisibility: () => visibility,
    });

    it.each([
      ['shared', 'shared'],
      ['world_readable', 'shared'],
      ['invited', 'from-invite'],
      ['joined', 'from-join'],
    ] as const)(
      'maps an encrypted room with %s visibility to %s',
      (visibility, expected) => {
        const { svc, client } = setupWrites();
        client.getRoom = (() => roomWith(true, visibility)) as never;

        expect(svc.inviteHistory('!r:hs')).toBe(expected);
      },
    );

    it('is null for an unencrypted or unknown room', () => {
      const { svc, client } = setupWrites();
      client.getRoom = (() => roomWith(false, 'shared')) as never;
      expect(svc.inviteHistory('!r:hs')).toBeNull();

      client.getRoom = (() => null) as never;
      expect(svc.inviteHistory('!r:hs')).toBeNull();
    });

    it('reads the exact account of a governance key', () => {
      const { svc, matrix } = setupWrites();
      const room = vi.fn(() => roomWith(true, 'joined'));
      ngMocks.stubMember(matrix, 'clientFor', (accountId: string) =>
        accountId === '@other:hs' ? asClient({ getRoom: room }) : null,
      );

      expect(
        svc.inviteHistory({ accountId: '@other:hs', roomId: '!r:hs' }),
      ).toBe('from-join');
      expect(room).toHaveBeenCalledWith('!r:hs');
    });
  });

  it('inviteUser keeps an exact Space invite on the opening Account', async () => {
    const { svc, matrix, client, invite } = setupWrites();
    const otherInvite = vi.fn().mockResolvedValue({});
    ngMocks.stubMember(matrix, 'instance', {
      getUserId: () => '@other:hs',
      invite: otherInvite,
    } as never);
    ngMocks.stubMember(matrix, 'clientFor', (accountId: string) =>
      accountId === '@me:hs' ? asClient(client) : null,
    );

    await firstValueFrom(
      svc.inviteUser({ accountId: '@me:hs', roomId: '!space:hs' }, '@bob:hs'),
    );

    expect(invite).toHaveBeenCalledWith('!space:hs', '@bob:hs');
    expect(otherInvite).not.toHaveBeenCalled();
  });

  it.each(['M_INVITE_BLOCKED', 'ORG.MATRIX.MSC4155.INVITE_BLOCKED'])(
    'inviteUser reports %s as the invitee not accepting invites',
    async (errcode) => {
      const { svc, invite } = setupWrites();
      invite.mockRejectedValue(
        new MatrixError({ errcode, error: 'blocked' }, 403),
      );

      await expect(
        firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs')),
      ).rejects.toEqual(new InviteBlockedError('@bob:hs'));
    },
  );

  it('inviteUser passes other failures through unchanged', async () => {
    const { svc, invite } = setupWrites();
    const forbidden = new MatrixError(
      { errcode: 'M_FORBIDDEN', error: 'no' },
      403,
    );
    invite.mockRejectedValue(forbidden);

    await expect(
      firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs')),
    ).rejects.toBe(forbidden);
  });

  it('inviteUser rejects an invalid user id without calling invite', async () => {
    const { svc, invite } = setupWrites();

    await expect(
      firstValueFrom(svc.inviteUser('!r:hs', '@bob')),
    ).rejects.toThrow();
    expect(invite).not.toHaveBeenCalled();
  });
});

// directRoomIds flattens the `m.direct` account-data map on each sync refresh so the
// read model can tag joined DMs without re-reading account data.
describe('RoomLibraryService directRoomIds', () => {
  function setup(
    direct: Record<string, string[]> | undefined,
  ): RoomLibraryService {
    const client = {
      getRooms: () => [],
      getAccountData: (type: string) =>
        type === 'm.direct' ? { getContent: () => direct ?? {} } : undefined,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    return svc;
  }

  it('flattens every DM room id from m.direct', () => {
    const svc = setup({
      '@bob:hs': ['!dm1:hs'],
      '@eve:hs': ['!dm2:hs', '!dm3:hs'],
    });

    expect([...svc.directRoomIds()].sort()).toEqual([
      '!dm1:hs',
      '!dm2:hs',
      '!dm3:hs',
    ]);
  });

  it('yields an empty set when m.direct is empty', () => {
    expect(setup({}).directRoomIds().size).toBe(0);
  });
});

// setFavourite writes/clears the `m.favourite` room tag; the read model refreshes
// once the write resolves. A remote favourite change (another device) arrives as a
// RoomEvent.Tags on the client and is coalesced into a refresh like any other listener.
describe('RoomLibraryService setFavourite', () => {
  function setup(initialFavourite: boolean) {
    let currentRooms = [
      fakeRoom({
        roomId: '!a:hs',
        name: 'general',
        favourite: initialFavourite,
      }),
    ];
    const setRoomTag = vi.fn().mockResolvedValue({});
    const deleteRoomTag = vi.fn().mockResolvedValue({});
    const handlers = new Map<string, () => void>();
    const client = {
      getRooms: () => currentRooms,
      setRoomTag,
      deleteRoomTag,
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    return {
      svc,
      setRoomTag,
      deleteRoomTag,
      handlers,
      setRooms: (rooms: ReturnType<typeof fakeRoom>[]) => {
        currentRooms = rooms;
      },
    };
  }

  it('favouriting a room writes the m.favourite tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(false);
    // The real server would now report the tag on the next read; simulate that
    // so the post-write refresh picks up the change.
    setRooms([fakeRoom({ roomId: '!a:hs', name: 'general', favourite: true })]);

    const command = svc.setFavourite('!a:hs', true);
    expect(setRoomTag).not.toHaveBeenCalled();

    await firstValueFrom(command);

    expect(setRoomTag).toHaveBeenCalledWith('!a:hs', 'm.favourite', {});
    expect(deleteRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].favourite).toBe(true);
  });

  it('unfavouriting a room deletes the m.favourite tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(true);
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', favourite: false }),
    ]);

    await firstValueFrom(svc.setFavourite('!a:hs', false));

    expect(deleteRoomTag).toHaveBeenCalledWith('!a:hs', 'm.favourite');
    expect(setRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].favourite).toBe(false);
  });

  it('demoting a room writes the m.lowpriority tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(false);
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: true }),
    ]);

    await firstValueFrom(svc.setLowPriority('!a:hs', true));

    expect(setRoomTag).toHaveBeenCalledWith('!a:hs', 'm.lowpriority', {});
    expect(deleteRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].lowPriority).toBe(true);
  });

  it('restoring a room deletes the m.lowpriority tag and refreshes on resolve', async () => {
    vi.useFakeTimers();
    const { svc, setRoomTag, deleteRoomTag, setRooms, handlers } = setup(false);

    // Get the projection to actually HOLD `true` first. Seeding the post-restore state and
    // then asserting `false` — which is what this test used to do — cannot fail: false is
    // also the value before the call, so it passed whether or not `refresh()` ever ran.
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: true }),
    ]);
    handlers.get(RoomEvent.Tags)?.();
    await windowEnds();
    expect(svc.rooms()[0].lowPriority).toBe(true);

    // Now the tag is gone server-side, and only the post-write refresh can pick that up.
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: false }),
    ]);
    await firstValueFrom(svc.setLowPriority('!a:hs', false));

    expect(deleteRoomTag).toHaveBeenCalledWith('!a:hs', 'm.lowpriority');
    expect(setRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].lowPriority).toBe(false);
  });

  it('rebuilds the list on a RoomEvent.Tags (remote favourite change from another device)', async () => {
    vi.useFakeTimers();
    const { svc, handlers, setRooms } = setup(false);
    expect(svc.rooms()[0].favourite).toBe(false);

    setRooms([fakeRoom({ roomId: '!a:hs', name: 'general', favourite: true })]);
    handlers.get(RoomEvent.Tags)?.();
    await windowEnds();

    expect(svc.rooms()[0].favourite).toBe(true);
  });
});

// Member projection coverage moved to RoomMembersService with Room Administration.

// In the mixed-account view a sidebar row can belong to a signed-in account that ISN'T
// active. Every mutating action therefore takes an optional owning-account id and must act
// on THAT account's client — running them on the active one silently no-ops at best and, for
// leave(), makes the wrong account leave a room.
describe('RoomLibraryService per-account actions', () => {
  function setup() {
    const activeClient = {
      getRoom: vi.fn(() => null),
      leave: vi.fn().mockResolvedValue({}),
      setRoomTag: vi.fn().mockResolvedValue({}),
      deleteRoomTag: vi.fn().mockResolvedValue({}),
      getRooms: () => [],
      on: vi.fn(),
      off: vi.fn(),
    };
    // markRead walks the live timeline for the newest confirmed event, so the owning
    // account's room needs one.
    const latest = { getId: () => '$latest', status: null };
    const ownerRoom = {
      ...fakeRoom({
        roomId: '!r:hs',
        name: 'general',
        favourite: true,
        lowPriority: true,
      }),
      getLiveTimeline: () => ({
        getEvents: () => [latest],
        getState: () => undefined,
      }),
    };
    const ownerClient = {
      getRoom: vi.fn((roomId: string) =>
        roomId === '!r:hs' ? ownerRoom : null,
      ),
      leave: vi.fn().mockResolvedValue({}),
      setRoomTag: vi.fn().mockResolvedValue({}),
      deleteRoomTag: vi.fn().mockResolvedValue({}),
      sendReadReceipt: vi.fn().mockResolvedValue({}),
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      getRooms: () => [ownerRoom],
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix } = provideRooms(activeClient);
    ngMocks.stubMember(
      matrix,
      'clientFor',
      vi.fn((id: string) =>
        id === '@owner:hs' ? asClient(ownerClient) : null,
      ),
    );
    return { svc, activeClient, ownerClient };
  }

  it('leaves on the owning account, not the active one', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.leave('!r:hs', '@owner:hs'));

    expect(ownerClient.leave).toHaveBeenCalledWith('!r:hs');
    expect(activeClient.leave).not.toHaveBeenCalled();
  });

  it('reads organisation tags from the exact joined Account', () => {
    const { svc, activeClient, ownerClient } = setup();

    expect(svc.organisationFor('@owner:hs', '!r:hs')).toEqual({
      favourite: true,
      lowPriority: true,
    });
    expect(ownerClient.getRoom).toHaveBeenCalledWith('!r:hs');
    expect(activeClient.getRoom).not.toHaveBeenCalled();
    expect(svc.organisationFor('@gone:hs', '!r:hs')).toBeNull();
  });

  it('still leaves on the active account when no owner is given', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.leave('!r:hs'));

    expect(activeClient.leave).toHaveBeenCalledWith('!r:hs');
    expect(ownerClient.leave).not.toHaveBeenCalled();
  });

  it('favourites on the owning account', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.setFavourite('!r:hs', true, '@owner:hs'));

    expect(ownerClient.setRoomTag).toHaveBeenCalledWith(
      '!r:hs',
      'm.favourite',
      {},
    );
    expect(activeClient.setRoomTag).not.toHaveBeenCalled();
  });

  it('acks the read receipt on the owning account', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.markRead('!r:hs', '@owner:hs'));

    expect(ownerClient.setRoomReadMarkers).toHaveBeenCalledWith(
      '!r:hs',
      '$latest',
    );
    expect(ownerClient.sendReadReceipt).toHaveBeenCalled();
    expect(activeClient.getRoom).not.toHaveBeenCalled();
  });

  // clientFor() is null for an account that has signed out or hasn't started yet. A
  // destructive action must fail loudly rather than fall through to the active client.
  it('errors rather than falling back when the owning account has no client', async () => {
    const { svc, activeClient } = setup();

    await expect(
      firstValueFrom(svc.leave('!r:hs', '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    await expect(
      firstValueFrom(svc.markRead('!r:hs', '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    expect(activeClient.leave).not.toHaveBeenCalled();
  });

  it('errors when favouriting on an account with no client', async () => {
    const { svc, activeClient } = setup();

    await expect(
      firstValueFrom(svc.setFavourite('!r:hs', true, '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    expect(activeClient.setRoomTag).not.toHaveBeenCalled();
  });

  it('answers exact selection availability without exposing an account client', () => {
    const { svc } = setup();

    expect(svc.selectionAvailability('@owner:hs', '!r:hs')).toBe('available');
    expect(svc.selectionAvailability('@owner:hs', '!missing:hs')).toBe(
      'unconfirmed',
    );
    expect(svc.selectionAvailability('@gone:hs', '!r:hs')).toBe('unavailable');
    expect(svc.selectionAvailability('@owner:hs', '#room:hs')).toBe(
      'unavailable',
    );
  });
});

describe('RoomLibraryService typing, per room', () => {
  /** A room whose members report a typing state, plus the client that owns it. */
  function setupTyping() {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const members: Record<
      string,
      { userId: string; name: string; typing: boolean }[]
    > = {
      '!a:hs': [
        { userId: '@alice:hs', name: 'Alice', typing: false },
        { userId: '@me:hs', name: 'Me', typing: false },
      ],
      '!b:hs': [{ userId: '@bob:hs', name: 'Bob', typing: false }],
    };
    const rooms = [
      fakeRoom({ roomId: '!a:hs', name: 'A' }),
      fakeRoom({ roomId: '!b:hs', name: 'B' }),
    ];
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => rooms,
      getUserId: () => '@me:hs',
      getRoom: (roomId: string) =>
        members[roomId]
          ? {
              getMembers: () => members[roomId],
              getMember: (userId: string) =>
                members[roomId].find((m) => m.userId === userId) ?? null,
            }
          : null,
      on: (event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, handler);
      },
      off: (event: string) => {
        handlers.delete(event);
      },
    };
    const { svc, matrix } = provideRooms(client);
    // Self-exclusion spans EVERY signed-in account, not just the active one, so the stub
    // has to name them — a bare provideRooms leaves accountIds empty and the local user
    // announces themselves.
    ngMocks.stubMember(matrix, 'accountIds', signal(['@me:hs']).asReadonly());
    const lifetime = svc.runProjection().subscribe();
    running.push(lifetime);

    /**
     * Flip a member's typing flag and fire the event the SDK would.
     *
     * The event carries `user_ids` — the room's WHOLE typing set — because that is what
     * `m.typing` is and what the service reads. A fake that omitted it would make the
     * service look broken while the real one worked, and vice versa.
     */
    const fire = (roomId: string, userId: string, typing: boolean) => {
      const member = members[roomId].find((m) => m.userId === userId);
      if (member) {
        member.typing = typing;
      }
      const user_ids = members[roomId]
        .filter((m) => m.typing)
        .map((m) => m.userId);
      handlers.get(RoomMemberEvent.Typing)?.(
        { getContent: () => ({ user_ids }) },
        { roomId, userId },
      );
    };

    return { svc, matrix, handlers, fire, members, lifetime };
  }

  it('projects a room typing set, excluding the local user', async () => {
    const { svc, fire } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    // Self must never appear: "You are typing" on your own room is the failure.
    fire('!a:hs', '@me:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);
  });

  it('excludes every signed-in account, not just the active one', async () => {
    // A room both accounts are joined to renders as ONE row, so filtering only the active
    // mxid let the user's own other account announce itself on their own room.
    const { svc, matrix, fire, members } = setupTyping();
    ngMocks.stubMember(
      matrix,
      'accountIds',
      signal(['@me:hs', '@other:hs']).asReadonly(),
    );
    members['!a:hs'].push({
      userId: '@other:hs',
      name: 'Other Me',
      typing: false,
    });

    fire('!a:hs', '@other:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toBeUndefined();

    // …and a genuine stranger still comes through, so the filter is not just off.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);
  });

  it('drops a room typing set when we leave the room', async () => {
    // A left room stops syncing, so its members never emit the "stopped" transition. The
    // key would survive the session and reappear on rejoin — frozen, because an unchanged
    // set writes nothing.
    const { svc, handlers, fire } = setupTyping();
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    handlers.get(RoomEvent.MyMembership)?.({ roomId: '!a:hs' }, 'leave');
    await Promise.resolve();

    expect(svc.typingByRoom()['!a:hs']).toBeUndefined();
  });

  it('keys each room separately and drops a room that goes quiet', async () => {
    const { svc, fire } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    fire('!b:hs', '@bob:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).toEqual({
      '!a:hs': ['Alice'],
      '!b:hs': ['Bob'],
    });

    fire('!a:hs', '@alice:hs', false);
    await Promise.resolve();
    expect(svc.typingByRoom()).toEqual({ '!b:hs': ['Bob'] });
  });

  it('writes nothing when a room typing set is unchanged', async () => {
    const { svc, fire } = setupTyping();

    // Positive control FIRST: without it the identity check below passes when the
    // listener was never registered at all, comparing undefined to undefined.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    const first = svc.typingByRoom();
    expect(first['!a:hs']).toEqual(['Alice']);

    // A repeat EDU with the same set. Coalesced, so the flush is what makes this a
    // real negative rather than a vacuous one.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).toBe(first);

    // …and it still CAN change, or the assertion above is satisfied by a dead writer.
    fire('!b:hs', '@bob:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).not.toBe(first);
  });

  it('detaches the listener and clears the map on teardown', async () => {
    const { svc, handlers, fire, lifetime } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    lifetime.unsubscribe();
    await Promise.resolve();

    // Both halves matter. A stale line naming the OUTGOING account's typists is the
    // bug the surrounding `reset` comments exist to prevent.
    expect(handlers.has(RoomMemberEvent.Typing)).toBe(false);
    expect(svc.typingByRoom()).toEqual({});
  });
});
