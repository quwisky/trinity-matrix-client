import { TestBed } from '@angular/core/testing';
import {
  ClientEvent,
  EventTimeline,
  EventType,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  RoomStateEvent,
  type IRoomEvent,
} from 'matrix-js-sdk';
import type { CryptoApi } from 'matrix-js-sdk/lib/crypto-api';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONVERSATION_PIN_POLICY,
  ConversationPinsController,
} from './conversation-pins.controller';
import type { ConversationPinPolicy } from './conversation-pins';
import { fakeEmitter } from '@trinity/testing';
import {
  ALICE,
  ME,
  ROOM,
  edit,
  encrypted,
  held,
  historyServer,
  json,
  loadIntoRoom,
  page,
  refusal,
  settle,
  type HistoryServer,
} from './history.spec-harness';

const KEY = {
  accountId: '@alice:example.org',
  roomId: '!room:example.org',
} as const;

const flush = () => new Promise((resolve) => setTimeout(resolve));

function setup({
  roomEncrypted = false,
  firstIsState = false,
  first = { body: 'First pinned message' } as Record<string, unknown>,
} = {}) {
  let pinned: unknown = ['$one'];
  const events = new Map([
    [
      '$one',
      {
        getId: () => '$one',
        getSender: () => '@bob:example.org',
        getOriginalContent: () => first,
        getTs: () => 10,
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        isEncrypted: () => false,
        isState: () => firstIsState,
        replacingEvent: () => null,
        status: null,
      },
    ],
    [
      '$two',
      {
        getId: () => '$two',
        getSender: () => '@carol:example.org',
        getOriginalContent: () => ({ body: 'Second pinned message' }),
        replacingEvent: () => null,
        getTs: () => 20,
        isDecryptionFailure: () => false,
        isRedacted: () => false,
        isState: () => false,
      },
    ],
  ]);
  const state = {
    getStateEvents: (type: string) =>
      type === EventType.RoomPinnedEvents
        ? { getContent: () => ({ pinned }) }
        : null,
  };
  const roomEmitter = fakeEmitter();
  const room = {
    roomId: KEY.roomId,
    hasEncryptionStateEvent: () => roomEncrypted,
    getLiveTimeline: () => ({
      getNeighbouringTimeline: () => null,
      getEvents: () => [],
      getState: () => state,
    }),
    findEventById: (eventId: string) => events.get(eventId),
    getMember: (userId: string) => ({
      name: userId === '@bob:example.org' ? 'Bob' : 'Carol',
      getMxcAvatarUrl: () => null,
    }),
    ...roomEmitter,
  };
  const clientEmitter = fakeEmitter();
  // Events the server holds but the loaded timeline does not.
  const remote = new Map<string, Record<string, unknown>>();
  const fetchRoomEvent = vi.fn((_roomId: string, eventId: string) => {
    const raw = remote.get(eventId);
    return raw
      ? Promise.resolve(raw)
      : Promise.reject(
          Object.assign(new Error('Not found'), { httpStatus: 404 }),
        );
  });
  const decryptEventIfNeeded = vi.fn((event: { decrypt?: () => void }) => {
    event.decrypt?.();
    return Promise.resolve();
  });
  const getEventMapper = () => (raw: Record<string, unknown>) => {
    const encrypted = raw['type'] === 'm.room.encrypted';
    let clear: Record<string, unknown> | null = encrypted
      ? null
      : (raw['content'] as Record<string, unknown>);
    return {
      getId: () => raw['event_id'],
      getSender: () => raw['sender'],
      getContent: () => clear ?? {},
      getOriginalContent: () => clear ?? {},
      replacingEvent: () => null,
      getClearContent: () => clear,
      getTs: () => raw['origin_server_ts'],
      isEncrypted: () => encrypted,
      isDecryptionFailure: () => false,
      isRedacted: () => raw['redacted'] === true,
      isState: () => false,
      decrypt: () => {
        clear = { body: raw['clear_body'] };
      },
    };
  };
  const sendStateEvent = vi.fn(() => Promise.resolve({ event_id: '$state' }));
  const client = {
    getUserId: () => KEY.accountId,
    getRoom: (roomId: string) => (roomId === KEY.roomId ? room : null),
    sendStateEvent,
    fetchRoomEvent,
    fetchRelations: () => Promise.resolve({ chunk: [] }),
    decryptEventIfNeeded,
    getEventMapper,
    ...clientEmitter,
  };
  const policy: {
    canMutate: ReturnType<typeof vi.fn<ConversationPinPolicy['canMutate']>>;
    authorize: ReturnType<typeof vi.fn<ConversationPinPolicy['authorize']>>;
  } = {
    canMutate: vi.fn(() => true),
    authorize: vi.fn(() => ({ kind: 'allowed' as const })),
  };
  TestBed.configureTestingModule({
    providers: [
      ConversationPinsController,
      { provide: CONVERSATION_PIN_POLICY, useValue: policy },
    ],
  });
  const controller = TestBed.inject(ConversationPinsController);
  controller.attach(KEY, client as never);
  const setPinned = (next: unknown) => {
    pinned = next;
  };
  return {
    controller,
    client,
    room,
    policy,
    sendStateEvent,
    remote,
    fetchRoomEvent,
    setPinned,
    // Sets the pinned ids, announces the change as the SDK would, then lets fetches settle.
    pin: async (ids: string[]) => {
      setPinned(ids);
      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPinnedEvents,
      });
      await flush();
    },
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('a pinned message fetched from the homeserver, read by the SDK', () => {
  const PINNED_KEY = { accountId: ME, roomId: ROOM };

  /** A room that pins `$pin`, an encrypted message its loaded history does not reach. */
  async function pinned(s: HistoryServer) {
    vi.spyOn(s.client, 'getCrypto').mockReturnValue({
      isEncryptionEnabledInRoom: async () => true,
      getEncryptionInfoForEvent: async () => null,
    } as Partial<CryptoApi> as CryptoApi);
    s.room
      .getLiveTimeline()
      .getState(EventTimeline.FORWARDS)
      ?.setStateEvents([
        new MatrixEvent({
          event_id: '$pins',
          room_id: ROOM,
          type: EventType.RoomPinnedEvents,
          state_key: '',
          sender: ALICE,
          content: { pinned: ['$pin'] },
        }),
      ]);
    TestBed.configureTestingModule({ providers: [ConversationPinsController] });
    const controller = TestBed.inject(ConversationPinsController);
    controller.attach(PINNED_KEY, s.client);
    await settled();
    return () => controller.messages().map((m) => `${m.status}: ${m.body}`);
  }

  /** Long enough for the requests and decryptions of a fetched pin. */
  async function settled(): Promise<void> {
    for (let i = 0; i < 8; i++) await settle();
    TestBed.tick();
    await settle();
  }

  /** `$pin` as the homeserver returns it, with `latest` bundled as its newest edit. */
  const answer = (latest?: IRoomEvent) => () =>
    json({
      ...encrypted('$pin', 5),
      unsigned: latest ? { 'm.relations': { 'm.replace': latest } } : {},
    });

  it('shows the text of its latest encrypted edit', async () => {
    const s = historyServer();
    const latest = edit('$edit', 9, '$pin', 'the new text');
    s.clear.set('$edit', latest.clear);
    s.events.set('$pin', answer(latest.wire));

    const shown = await pinned(s);

    expect(shown()).toEqual(['loaded: the new text']);
  });

  it('asks for the latest edit when the homeserver sends none along', async () => {
    const s = historyServer();
    const older = edit('$older', 8, '$pin', 'the text between');
    const latest = edit('$edit', 9, '$pin', 'the new text');
    const other = edit('$other', 10, '$pin', 'not theirs', '@carol:hs');
    for (const { wire, clear } of [older, latest, other]) {
      s.clear.set(wire.event_id, clear);
    }
    s.events.set('$pin', answer());
    s.relations.set('$pin', page([other.wire, latest.wire, older.wire]));

    const shown = await pinned(s);

    expect(shown()).toEqual(['loaded: the new text']);
  });

  it('does not show a message whose edits it could not ask for', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    s.relations.set('$pin', refusal(500, 'M_UNKNOWN'));

    const shown = await pinned(s);

    expect(shown()).toEqual(['failed: ']);
  });

  it('shows a message whose homeserver knows no relations', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    s.relations.set('$pin', refusal(404, 'M_UNRECOGNIZED'));

    const shown = await pinned(s);

    expect(shown()).toEqual(['loaded: secret $pin']);
  });

  /** Sync's report of an event, which the SDK files in no timeline when it lacks the target. */
  const sync = (s: HistoryServer, event: IRoomEvent) =>
    s.client.emit(ClientEvent.Event, new MatrixEvent(event));

  const deletion = (redacts: string): IRoomEvent => ({
    ...encrypted('$deletion', 20),
    type: EventType.RoomRedaction,
    content: { redacts },
    redacts,
  });

  const deleted = () =>
    json({
      ...encrypted('$pin', 5),
      content: {},
      unsigned: { redacted_because: deletion('$pin') },
    });

  it('drops its text at once when the message is deleted', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);
    expect(shown()).toEqual(['loaded: secret $pin']);

    s.events.set('$pin', deleted);
    sync(s, deletion('$pin'));
    await Promise.resolve();
    expect(shown()).toEqual(['loading: ']);

    await settled();
    expect(shown()).toEqual([]);
  });

  it('drops its text at once when the deletion also relates to another event', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);

    s.events.set('$pin', deleted);
    sync(s, {
      ...deletion('$pin'),
      content: {
        redacts: '$pin',
        'm.relates_to': { rel_type: 'm.replace', event_id: '$other' },
      },
    });
    await settled();

    expect(shown()).toEqual([]);
  });

  it('keeps no text a request brought from before the deletion', async () => {
    const s = historyServer();
    const before = held();
    s.events.set('$pin', before.answer);
    const shown = await pinned(s);

    s.events.set('$pin', deleted);
    sync(s, deletion('$pin'));
    before.send(encrypted('$pin', 5));
    await settled();

    expect(shown()).toEqual([]);
  });

  it('shows the new text once its sender edits it, and the old one if that edit is deleted', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);
    const latest = edit('$edit', 9, '$pin', 'the new text');
    s.clear.set('$edit', latest.clear);

    s.events.set('$pin', answer(latest.wire));
    sync(s, latest.wire);
    await settled();
    expect(shown()).toEqual(['loaded: the new text']);

    s.events.set('$pin', answer());
    sync(s, deletion('$edit'));
    await settled();
    expect(shown()).toEqual(['loaded: secret $pin']);
  });

  it('drops its text when the deletion fell into a gap in the sync', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);

    s.events.set('$pin', deleted);
    s.room.resetLiveTimeline('gap', undefined);
    await settled();

    expect(shown()).toEqual([]);
  });

  it('keeps its text when asking again after a gap fails, and asks again later', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);

    s.events.set('$pin', refusal(502, 'M_UNKNOWN'));
    s.room.resetLiveTimeline('gap', undefined);
    await settled();
    expect(shown()).toEqual(['loaded: secret $pin']);

    s.events.set('$pin', deleted);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    await loadIntoRoom(s, [encrypted('$next', 30)]);
    await settled();
    expect(shown()).toEqual([]);
  });

  it('keeps no text after a deletion when asking again fails', async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    const shown = await pinned(s);

    s.events.set('$pin', refusal(502, 'M_UNKNOWN'));
    s.room.resetLiveTimeline('gap', undefined);
    sync(s, deletion('$pin'));
    await settled();

    expect(shown()).toEqual(['failed: ']);
  });

  it("asks for it once only when others' events name it", async () => {
    const s = historyServer();
    s.events.set('$pin', answer());
    await pinned(s);
    const asked = s.requests.length;

    sync(s, edit('$edit', 9, '$pin', 'not theirs', '@carol:hs').wire);
    sync(s, encrypted('$other', 9));
    await settled();

    expect(s.requests).toHaveLength(asked);
  });
});

describe('ConversationPinsController', () => {
  it('projects authoritative pinned state for one exact Conversation', () => {
    const { controller } = setup();

    expect(controller.eventIds()).toEqual(['$one']);
    expect(controller.messages()).toEqual([
      {
        id: '$one',
        sender: '@bob:example.org',
        senderName: 'Bob',
        senderAvatarMxc: null,
        body: 'First pinned message',
        ts: 10,
        status: 'loaded',
        shield: null,
      },
    ]);
    expect(controller.canMutate()).toBe(true);
  });

  it('shows a pinned spoiler as its label, not its text', () => {
    const { controller } = setup({
      first: {
        body: 'who? the butler did it',
        formatted_body: 'who? <span data-mx-spoiler>the butler did it</span>',
      },
    });

    expect(controller.messages()[0]?.body).toBe('who? Spoiler');
  });

  it('marks a pinned message that arrived unencrypted in an encrypted room', () => {
    const { controller } = setup({ roomEncrypted: true });

    expect(controller.messages()[0]).toMatchObject({
      body: 'First pinned message',
      shield: {
        level: 'unencrypted',
        reasonKey: 'timeline.shield.unencrypted.reason',
      },
    });
  });

  it('lists no pinned state event, which is never shown as a message', () => {
    const { controller } = setup({ roomEncrypted: true, firstIsState: true });

    expect(controller.messages()).toEqual([]);
  });

  it('reconciles remote state and late timeline resolution from the SDK', async () => {
    const { controller, room, setPinned } = setup();
    setPinned(['$two']);

    room.emit(RoomStateEvent.Events, {
      getType: () => EventType.RoomPinnedEvents,
    });

    expect(controller.eventIds()).toEqual(['$two']);
    expect(controller.messages()[0]?.id).toBe('$two');

    room.emit(RoomEvent.Timeline);
    await Promise.resolve();
    expect(controller.messages()[0]?.body).toBe('Second pinned message');
  });

  it('keeps writes cold, delegates policy, and waits for authoritative state', async () => {
    const { controller, policy, sendStateEvent } = setup();
    const command = controller.pin('$two');

    expect(sendStateEvent).not.toHaveBeenCalled();
    await expect(firstValueFrom(command)).resolves.toEqual({
      kind: 'applied',
      operation: 'pin',
    });
    expect(policy.authorize).toHaveBeenCalledWith(KEY, 'pin', '$two');
    expect(sendStateEvent).toHaveBeenCalledWith(
      KEY.roomId,
      EventType.RoomPinnedEvents,
      { pinned: ['$one', '$two'] },
      '',
    );
    // The command does not invent local state: the next room-state event is the
    // authority that publishes the new pin set.
    expect(controller.eventIds()).toEqual(['$one']);
  });

  it('returns a typed policy rejection without touching the SDK', async () => {
    const { controller, policy, sendStateEvent } = setup();
    policy.authorize.mockReturnValue({
      kind: 'rejected',
      failure: 'not-allowed',
    });

    await expect(firstValueFrom(controller.unpin('$one'))).resolves.toEqual({
      kind: 'rejected',
      operation: 'unpin',
      failure: 'not-allowed',
      retryable: false,
    });
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it.each([{}, 7, 'abc', null, { length: 0 }])(
    'opens with no pins when the pinned list is %j',
    (malformed) => {
      const { controller, setPinned, room, client } = setup();
      setPinned(malformed);

      controller.release();
      expect(() => controller.attach(KEY, client as never)).not.toThrow();

      expect(controller.eventIds()).toEqual([]);
      expect(controller.messages()).toEqual([]);
      expect(room.listenerCount(RoomStateEvent.Events)).toBe(1);
    },
  );

  it('does nothing when attached again to the same Conversation', () => {
    const { controller, room, client } = setup();
    const read = vi.spyOn(
      controller as unknown as { readRoomState: () => void },
      'readRoomState',
    );

    controller.attach(KEY, client as never);

    expect(read).not.toHaveBeenCalled();
    expect(room.listenerCount(RoomStateEvent.Events)).toBe(1);
  });

  it('keeps only string ids from a mixed pinned list', () => {
    const { controller, setPinned, client } = setup();
    setPinned(['$one', 4, null, { a: 1 }, '$two']);
    controller.release();
    controller.attach(KEY, client as never);

    expect(controller.eventIds()).toEqual(['$one', '$two']);
  });

  it('releases its listeners when reading the room state fails', () => {
    const { controller, room, client } = setup();
    vi.spyOn(
      controller as unknown as { readRoomState: () => void },
      'readRoomState',
    ).mockImplementation(() => {
      throw new Error('unreadable');
    });

    controller.release();
    expect(() => controller.attach(KEY, client as never)).toThrow('unreadable');

    expect(room.listenerCount(RoomStateEvent.Events)).toBe(0);
    expect(room.listenerCount(RoomEvent.Timeline)).toBe(0);
    expect(client.listenerCount(MatrixEventEvent.Decrypted)).toBe(0);
  });

  it('caps the pin list and fetches a few pins at a time', async () => {
    const { controller, setPinned, client, fetchRoomEvent } = setup();
    let inFlight = 0;
    let peak = 0;
    fetchRoomEvent.mockImplementation(async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight--;
      throw Object.assign(new Error('Not found'), { httpStatus: 404 });
    });
    setPinned(Array.from({ length: 250 }, (_, i) => `$p${i}`));
    controller.release();
    controller.attach(KEY, client as never);

    expect(controller.eventIds()).toHaveLength(100);
    await vi.waitFor(() => expect(fetchRoomEvent).toHaveBeenCalledTimes(100));
    expect(peak).toBe(4);
  });

  describe('writes keep what the display list drops', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `$p${i}`);
    const sent = (sendStateEvent: { mock: { calls: unknown[][] } }) =>
      sendStateEvent.mock.calls[0]?.[2];

    it('unpins from a 130-pin room without dropping the other 129', async () => {
      const { controller, setPinned, client, sendStateEvent } = setup();
      setPinned(ids(130));
      controller.release();
      controller.attach(KEY, client as never);

      await firstValueFrom(controller.unpin('$p120'));

      expect(sent(sendStateEvent)).toEqual({
        pinned: ids(130).filter((id) => id !== '$p120'),
      });
    });

    it('keeps non-string entries when unpinning', async () => {
      const { controller, setPinned, client, sendStateEvent } = setup();
      setPinned(['$a', 5, '$b', null]);
      controller.release();
      controller.attach(KEY, client as never);

      await firstValueFrom(controller.unpin('$a'));

      expect(sent(sendStateEvent)).toEqual({ pinned: [5, '$b', null] });
    });

    it('appends a pin to a 100-pin room and then shows it', async () => {
      const { controller, setPinned, client, room, sendStateEvent } = setup();
      setPinned(ids(100));
      controller.release();
      controller.attach(KEY, client as never);

      await firstValueFrom(controller.pin('$new'));

      expect(sent(sendStateEvent)).toEqual({ pinned: [...ids(100), '$new'] });
      setPinned([...ids(100), '$new']);
      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPinnedEvents,
      });
      expect(controller.eventIds().at(-1)).toBe('$new');
      expect(controller.eventIds()).toHaveLength(100);
    });

    it('shows the newest 100 pins and still knows the older ones', () => {
      const { controller, setPinned, client } = setup();
      setPinned(ids(130));
      controller.release();
      controller.attach(KEY, client as never);

      expect(controller.eventIds()).toEqual(ids(130).slice(30));
      expect(controller.isPinned('$p0')).toBe(true);
      expect(controller.isPinned('$nope')).toBe(false);
    });
  });

  describe('bounded pin fetches', () => {
    const ids = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    function hung() {
      const fixture = setup();
      const settle: Array<() => void> = [];
      fixture.fetchRoomEvent.mockImplementation(
        (_roomId: string, eventId: string) =>
          new Promise((resolve) =>
            settle.push(() =>
              resolve({
                event_id: eventId,
                room_id: KEY.roomId,
                sender: '@bob:example.org',
                type: 'm.room.message',
                origin_server_ts: 5,
                content: { body: `Body ${eventId}` },
              }),
            ),
          ),
      );
      const changeTo = (next: string[]) => {
        fixture.setPinned(next);
        fixture.room.emit(RoomStateEvent.Events, {
          getType: () => EventType.RoomPinnedEvents,
        });
      };
      const flush = () => new Promise((resolve) => setTimeout(resolve));
      return { ...fixture, settle, changeTo, flush };
    }

    it('drops queued pins when the list changes, and still resolves the new list', async () => {
      const f = hung();
      f.changeTo(ids('$q', 6));
      expect(f.fetchRoomEvent).toHaveBeenCalledTimes(4);

      f.changeTo(['$r0']);
      f.settle.splice(0).forEach((fn) => fn());
      await f.flush();

      expect(f.fetchRoomEvent.mock.calls.map((c) => c[1])).toEqual([
        '$q0',
        '$q1',
        '$q2',
        '$q3',
        '$r0',
      ]);
      f.settle.splice(0).forEach((fn) => fn());
      await f.flush();
      expect(f.controller.messages()).toMatchObject([
        { id: '$r0', status: 'loaded', body: 'Body $r0' },
      ]);
    });

    it('resolves queued pins of the current list as slots free up', async () => {
      const f = hung();
      f.changeTo(ids('$q', 6));
      f.settle.splice(0).forEach((fn) => fn());
      await f.flush();
      f.settle.splice(0).forEach((fn) => fn());
      await f.flush();

      expect(f.fetchRoomEvent).toHaveBeenCalledTimes(6);
      expect(f.controller.messages().map((m) => m.status)).toEqual(
        Array(6).fill('loaded'),
      );
    });

    it('starts no queued fetch after release and ignores late results', async () => {
      const f = hung();
      f.changeTo(ids('$q', 6));

      f.controller.release();
      f.settle.splice(0).forEach((fn) => fn());
      await f.flush();

      expect(f.fetchRoomEvent).toHaveBeenCalledTimes(4);
      expect(f.controller.messages()).toEqual([]);
    });

    it('treats a second release as a no-op', () => {
      const { controller } = setup();
      controller.release();

      expect(() => controller.release()).not.toThrow();
      expect(controller.resources().listenerCount).toBe(0);
    });

    it('survives a malformed list arriving after attach', () => {
      const { controller, setPinned, room } = setup();
      setPinned({});

      expect(() =>
        room.emit(RoomStateEvent.Events, {
          getType: () => EventType.RoomPinnedEvents,
        }),
      ).not.toThrow();
      expect(controller.eventIds()).toEqual([]);
      expect(controller.messages()).toEqual([]);
    });
  });

  it('detaches every listener and rejects commands after release', async () => {
    const { controller, room, client } = setup();
    expect(controller.resources().listenerCount).toBe(5);

    controller.release();

    expect(room.listenerCount(RoomStateEvent.Events)).toBe(0);
    expect(room.listenerCount(RoomEvent.Timeline)).toBe(0);
    expect(room.listenerCount(RoomEvent.TimelineReset)).toBe(0);
    expect(client.listenerCount(MatrixEventEvent.Decrypted)).toBe(0);
    expect(client.listenerCount(ClientEvent.Event)).toBe(0);
    expect(controller.resources()).toEqual({
      listenerCount: 0,
      retainedBytes: 0,
    });
    await expect(firstValueFrom(controller.pin('$two'))).resolves.toMatchObject(
      {
        kind: 'rejected',
        failure: 'conversation-unavailable',
      },
    );
    await expect(
      firstValueFrom(controller.unpin('$one')),
    ).resolves.toMatchObject({
      kind: 'rejected',
      failure: 'conversation-unavailable',
    });
  });

  describe('pins outside the loaded timeline', () => {
    const raw = (id: string, over: Record<string, unknown> = {}) => ({
      event_id: id,
      room_id: KEY.roomId,
      sender: '@bob:example.org',
      type: 'm.room.message',
      origin_server_ts: 5,
      content: { body: `Old ${id}` },
      ...over,
    });
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    it('lists a loading row, then the fetched message, in pin order', async () => {
      const { controller, remote, fetchRoomEvent, setPinned, room } = setup();
      remote.set('$old', raw('$old'));
      setPinned(['$old', '$one']);
      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPinnedEvents,
      });

      expect(controller.messages().map((m) => [m.id, m.status])).toEqual([
        ['$old', 'loading'],
        ['$one', 'loaded'],
      ]);
      await flush();

      expect(fetchRoomEvent).toHaveBeenCalledWith(KEY.roomId, '$old');
      expect(controller.messages()).toMatchObject([
        { id: '$old', status: 'loaded', body: 'Old $old', senderName: 'Bob' },
        { id: '$one', status: 'loaded' },
      ]);
    });

    it('fetches each unloaded pin once, not on every recompute', async () => {
      const { controller, remote, fetchRoomEvent, room, pin } = setup();
      remote.set('$old', raw('$old'));
      await pin(['$old']);
      room.emit(RoomEvent.Timeline);
      await flush();
      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPowerLevels,
      });
      await flush();

      expect(fetchRoomEvent).toHaveBeenCalledTimes(1);
      expect(controller.messages()[0]?.status).toBe('loaded');
    });

    it('shows an unavailable row when the server will not return the event', async () => {
      const { controller, pin } = setup();
      await pin(['$gone', '$one']);

      expect(controller.messages().map((m) => [m.id, m.status])).toEqual([
        ['$gone', 'unavailable'],
        ['$one', 'loaded'],
      ]);
    });

    it('decrypts an encrypted pin before showing it', async () => {
      const { controller, remote, pin } = setup();
      remote.set(
        '$secret',
        raw('$secret', {
          type: 'm.room.encrypted',
          clear_body: 'Decrypted text',
        }),
      );
      await pin(['$secret']);

      expect(controller.messages()[0]).toMatchObject({
        status: 'loaded',
        body: 'Decrypted text',
      });
    });

    it('skips a redacted pin as before', async () => {
      const { controller, remote, pin } = setup();
      remote.set('$old', raw('$old', { redacted: true }));
      await pin(['$old']);

      expect(controller.messages()).toEqual([]);
    });

    it('reports a pin whose fetch fails as failed, not unavailable', async () => {
      const { controller, fetchRoomEvent, pin } = setup();
      fetchRoomEvent.mockRejectedValueOnce(new Error('network down'));
      await pin(['$old']);

      expect(controller.messages().map((m) => [m.id, m.status])).toEqual([
        ['$old', 'failed'],
      ]);
    });

    it('retries a failed pin after the next invalidation', async () => {
      const { controller, remote, fetchRoomEvent, room, pin } = setup();
      remote.set('$old', raw('$old'));
      fetchRoomEvent.mockRejectedValueOnce(new Error('network down'));
      await pin(['$old']);
      expect(controller.messages()[0]?.status).toBe('failed');

      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPowerLevels,
      });
      await flush();

      expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
      expect(controller.messages()[0]?.status).toBe('loaded');
    });

    it.each([
      [
        'Decrypted',
        () => [MatrixEventEvent.Decrypted, { getRoomId: () => KEY.roomId }],
      ],
      ['Timeline', () => [RoomEvent.Timeline]],
    ] as const)(
      'retries a failed pin after a %s event',
      async (_name, args) => {
        const { controller, remote, client, room, fetchRoomEvent, pin } =
          setup();
        remote.set('$old', raw('$old'));
        fetchRoomEvent.mockRejectedValueOnce(new Error('network down'));
        await pin(['$old']);
        expect(controller.messages()[0]?.status).toBe('failed');

        vi.setSystemTime(Date.now() + 30_000);
        const [event, ...rest] = args() as [string, ...unknown[]];
        (event === MatrixEventEvent.Decrypted ? client : room).emit(
          event,
          ...rest,
        );
        await flush();

        expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
        expect(controller.messages()[0]?.status).toBe('loaded');
      },
    );

    it('throttles automatic retries to one per 30 seconds', async () => {
      const { controller, room, fetchRoomEvent, pin } = setup();
      fetchRoomEvent.mockRejectedValue(new Error('network down'));
      await pin(['$old']);
      expect(fetchRoomEvent).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + 10_000);
      room.emit(RoomEvent.Timeline);
      room.emit(RoomEvent.Timeline);
      await flush();
      expect(fetchRoomEvent).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + 20_000);
      room.emit(RoomEvent.Timeline);
      await flush();
      expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
      expect(controller.messages()[0]?.status).toBe('failed');
    });

    it('keeps showing failed, never loading, while a failed pin is re-fetched', async () => {
      const { controller, remote, fetchRoomEvent, pin } = setup();
      remote.set('$old', raw('$old'));
      fetchRoomEvent.mockRejectedValueOnce(new Error('network down'));
      await pin(['$old']);
      let release!: () => void;
      fetchRoomEvent.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(remote.get('$old') as never);
          }),
      );

      controller.retryFailed();
      await flush();
      expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
      expect(controller.messages()[0]?.status).toBe('failed');

      release();
      await flush();
      expect(controller.messages()[0]?.status).toBe('loaded');
    });

    it('retries failed pins on retryFailed but never an unavailable one', async () => {
      const { controller, remote, fetchRoomEvent, pin } = setup();
      remote.set('$old', raw('$old'));
      fetchRoomEvent.mockRejectedValueOnce(new Error('network down'));
      await pin(['$old', '$gone']);
      expect(fetchRoomEvent).toHaveBeenCalledTimes(2);

      controller.retryFailed();
      await flush();

      expect(fetchRoomEvent).toHaveBeenCalledTimes(3);
      expect(controller.messages().map((m) => [m.id, m.status])).toEqual([
        ['$old', 'loaded'],
        ['$gone', 'unavailable'],
      ]);
    });

    it('drops a fetch that resolves after the pin list changed', async () => {
      const { controller, remote, fetchRoomEvent, setPinned, room, pin } =
        setup();
      remote.set('$old', raw('$old'));
      remote.set('$newer', raw('$newer'));
      setPinned(['$old']);
      room.emit(RoomStateEvent.Events, {
        getType: () => EventType.RoomPinnedEvents,
      });
      await pin(['$newer']);

      expect(fetchRoomEvent).toHaveBeenCalledTimes(2);
      expect(controller.messages().map((m) => m.id)).toEqual(['$newer']);
    });
  });
});
