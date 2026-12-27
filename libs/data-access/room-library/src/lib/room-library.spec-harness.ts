// Shared fakes for the RoomLibraryService specs.
//
// room-library.service.spec.ts (the read model) and room-library.writes.spec.ts (writes,
// per-account actions and typing) drive the same service over the same fake rooms and client.
import { TestBed } from '@angular/core/testing';
import { signal, type WritableSignal } from '@angular/core';
import type { MatrixClient } from 'matrix-js-sdk';
import { MockProvider, ngMocks } from 'ng-mocks';
import { afterEach, vi } from 'vitest';
import { RoomLibraryService } from './room-library.service';
import { ROOM_LIBRARY_GOVERNANCE_POLICY } from './room-library-governance-policy';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { PrivacySettingsService } from '@trinity/platform-native';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';

// A live-timeline event shaped like the bits messagePreview() reads.
export function timelineEvent(over: {
  type?: string;
  body?: string;
  /** Its `formatted_body`. */
  html?: string;
  redacted?: boolean;
  decryptionFailure?: boolean;
  encrypted?: boolean;
  ts?: number;
  /** A local echo's send status. */
  status?: string;
  /** A state event, whatever its type. */
  state?: boolean;
  /** An edit attached to the message by someone else: the text it would show. */
  editedByOther?: string;
  /** The sender's own edit of the message. */
  edit?: { body: string; encrypted?: boolean; ts?: number };
}) {
  const own = { body: over.body ?? '', formatted_body: over.html };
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
    isState: () => over.state ?? false,
    status: over.status ?? null,
  };
}

/** Wait out the room list's coalescing window (`coalesceMs`); needs fake timers. */
export const windowEnds = () => vi.advanceTimersByTimeAsync(100);

// Minimal fakes shaped like the bits of matrix-js-sdk that RoomLibraryService reads.
export function fakeRoom(opts: {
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
  /** The room's unexpired sticky events. */
  stickyEvents?: {
    type: string;
    sender: string;
    content: Record<string, unknown>;
  }[];
}) {
  const stickyListeners = new Set<() => void>();
  return {
    roomId: opts.roomId,
    getMember: () => null,
    on: (_event: string, listener: () => void) => stickyListeners.add(listener),
    off: (_event: string, listener: () => void) =>
      stickyListeners.delete(listener),
    /** What the SDK emits when a sticky event is added, replaced or expires. */
    emitStickyUpdate: () => stickyListeners.forEach((listener) => listener()),
    stickyListenerCount: () => stickyListeners.size,
    _unstable_getStickyEvents: () =>
      (opts.stickyEvents ?? []).map((event) => ({
        getType: () => event.type,
        getTs: () => 0,
        getContent: () => event.content,
        getSender: () => event.sender,
        getStateKey: () => undefined,
      })),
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
              getSender: () => undefined,
              getStateKey: () => undefined,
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
export const asClient = (fake: object): MatrixClient =>
  fake as unknown as MatrixClient;

/**
 * Provide RoomLibraryService with a MockProvider-backed MatrixClientService whose
 * `instance` getter yields `client` and whose `isInitialized` is true, matching the
 * data-holder shape the service reads. Returns both so tests can re-point `instance`.
 */
export function provideRooms(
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
      provideLocaleStub(),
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
export const running: { unsubscribe(): void }[] = [];

/** Stop the projections a test left in `running` and restore real timers after each test. */
export function useProjectionCleanup(): void {
  afterEach(() => {
    for (const projection of running.splice(0)) projection.unsubscribe();
    vi.useRealTimers();
  });
}
