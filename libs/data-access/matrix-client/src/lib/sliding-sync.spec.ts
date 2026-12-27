import {
  ClientEvent,
  ConnectionError,
  RoomEvent,
  SlidingSyncEvent,
  SyncState,
  createClient,
  type MatrixClient,
} from 'matrix-js-sdk';
import { logger } from 'matrix-js-sdk/lib/logger';
import {
  SlidingSyncState,
  type MSC3575RoomData,
  type MSC3575SlidingSyncRequest,
  type MSC3575SlidingSyncResponse,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { SlidingSyncSdk } from 'matrix-js-sdk/lib/sliding-sync-sdk';
import { describe, expect, it, vi } from 'vitest';
import { roomCallMemberEvents } from '@trinity/util/matrix';
import { createSlidingSync, focusRoom, nextRoomRange } from './sliding-sync';

const fakeClient = { baseUrl: 'https://hs.example' } as unknown as MatrixClient;

type Reply = MSC3575SlidingSyncResponse | { httpStatus: number };

/**
 * A client whose sliding sync endpoint records each request body and answers from `replies`
 * in order; with none left, a request stays open until the SDK aborts it.
 */
function fakeServer(replies: Reply[]) {
  const requests: MSC3575SlidingSyncRequest[] = [];
  const slidingSync = vi.fn(
    (body: MSC3575SlidingSyncRequest, _url: string, signal: AbortSignal) => {
      requests.push(structuredClone(body));
      const reply = replies.shift();
      if (reply && 'httpStatus' in reply) {
        return Promise.reject(Object.assign(new Error('bad request'), reply));
      }
      if (reply) return Promise.resolve(reply);
      return new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      );
    },
  );
  const client = {
    baseUrl: 'https://hs.example',
    slidingSync,
  } as unknown as MatrixClient;
  return { client, requests };
}

const listReply = (pos: string, count: number): MSC3575SlidingSyncResponse => ({
  pos,
  lists: { all_rooms: { count } },
  rooms: {},
  extensions: {},
});

/** Resolves once the SDK has sent `count` requests. */
const sent = (requests: unknown[], count: number) =>
  vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(count));

describe('nextRoomRange', () => {
  it.each([
    [19, 250, [0, 119]],
    [119, 250, [0, 219]],
    [219, 250, [0, 249]],
    [249, 250, null],
    [19, 5, null],
    [19, 0, null],
  ])('(%i, %i) -> %j', (end, count, expected) => {
    expect(nextRoomRange(end, count)).toEqual(expected);
  });
});

describe('createSlidingSync', () => {
  it('starts with the first window and the required state', () => {
    const params =
      createSlidingSync(fakeClient).slidingSync.getListParams('all_rooms');
    expect(params?.ranges).toEqual([[0, 19]]);
    expect(params?.timeline_limit).toBe(20);
    expect(params?.required_state).toEqual(
      expect.arrayContaining([
        ['m.room.topic', ''],
        ['m.room.power_levels', ''],
        // Rewritten as a whole by the app, so a missing one erases what others set.
        ['m.room.pinned_events', ''],
        ['m.room.server_acl', ''],
        ['m.room.history_visibility', ''],
        ['m.room.guest_access', ''],
        ['m.room.member', '$ME'],
        // A closed room rings, and shows its call, only with its call members at hand.
        ['org.matrix.msc3401.call.member', '*'],
        ['m.policy.rule.user', '*'],
        ['m.room.rule.user', '*'],
        ['org.matrix.mjolnir.rule.user', '*'],
        ['m.policy.rule.server', '*'],
        ['m.room.rule.server', '*'],
        ['org.matrix.mjolnir.rule.server', '*'],
        ['m.policy.rule.room', '*'],
        ['m.room.rule.room', '*'],
        ['org.matrix.mjolnir.rule.room', '*'],
      ]),
    );
  });

  it('delivers every message of a closed room that came between two polls', async () => {
    const client = createClient({
      baseUrl: 'https://hs.example',
      userId: '@me:hs',
    });
    for (const level of ['debug', 'info', 'warn'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
    const polls = [['$seen'], ['$mention', '$reply']];
    let answered = 0;
    vi.spyOn(client, 'slidingSync').mockImplementation(
      async (body, _proxy, signal) => {
        const eventIds = polls[answered];
        if (!eventIds) {
          return new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(signal.reason)),
          );
        }
        // As Synapse does: the newest events up to the limit, live only after the first answer.
        const limit = body.lists?.['all_rooms'].timeline_limit ?? 0;
        const timeline = eventIds.slice(-limit).map((event_id) => ({
          event_id,
          type: 'm.room.message',
          sender: '@other:hs',
          origin_server_ts: 1,
          content: { msgtype: 'm.text', body: 'hello' },
        }));
        answered += 1;
        return {
          pos: `p${answered}`,
          lists: { all_rooms: { count: 1 } },
          rooms: {
            '!closed:hs': {
              name: 'Closed',
              required_state: [],
              timeline,
              initial: answered === 1,
              limited: timeline.length < eventIds.length,
              num_live: answered === 1 ? 0 : timeline.length,
            } as unknown as MSC3575RoomData,
          },
          extensions: {},
        };
      },
    );
    const live: (string | undefined)[] = [];
    client.on(RoomEvent.Timeline, (event, _room, _toStart, _removed, data) => {
      if (data.liveEvent) live.push(event.getId());
    });
    const { slidingSync } = createSlidingSync(client);
    new SlidingSyncSdk(slidingSync, client, {}, { logger });

    void slidingSync.start();
    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalledTimes(3));
    slidingSync.stop();

    expect(live).toEqual(['$mention', '$reply']);
  });

  it('counts a caller who left a closed room and joined it again', async () => {
    const client = createClient({
      baseUrl: 'https://hs.example',
      userId: '@me:hs',
    });
    for (const level of ['debug', 'info', 'warn'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
    const event = (type: string, id: string, content: object) => ({
      event_id: id,
      type,
      state_key: '@caller:hs',
      sender: '@caller:hs',
      origin_server_ts: 1,
      content,
    });
    const member = (membership: string) =>
      event('m.room.member', `$${membership}`, { membership });
    const call = event('org.matrix.msc3401.call.member', '$call', {});
    const polls = [
      { state: [member('leave')], timeline: [] },
      // As Synapse does: a member arrives as state only when the request asks for them.
      { state: [call], members: [member('join')], timeline: [call] },
    ];
    let answered = 0;
    vi.spyOn(client, 'slidingSync').mockImplementation(
      async (body, _proxy, signal) => {
        const poll = polls[answered];
        if (!poll) {
          return new Promise((_, reject) =>
            signal?.addEventListener('abort', () => reject(signal.reason)),
          );
        }
        answered += 1;
        const asksForMembers = body.lists?.['all_rooms'].required_state?.some(
          ([type, key]) => type === 'm.room.member' && key === '$LAZY',
        );
        return {
          pos: `p${answered}`,
          lists: { all_rooms: { count: 1 } },
          rooms: {
            '!closed:hs': {
              name: 'Closed',
              required_state: [
                ...poll.state,
                ...(asksForMembers ? (poll.members ?? []) : []),
              ],
              timeline: poll.timeline,
              initial: answered === 1,
              num_live: poll.timeline.length,
            } as unknown as MSC3575RoomData,
          },
          extensions: {},
        };
      },
    );
    const { slidingSync } = createSlidingSync(client);
    new SlidingSyncSdk(slidingSync, client, {}, { logger });

    void slidingSync.start();
    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalledTimes(3));
    slidingSync.stop();

    const room = client.getRoom('!closed:hs')!;
    expect(roomCallMemberEvents(room).map((e) => e.getId())).toEqual(['$call']);
  });

  /** The sync states of a client that syncs once and whose next request ends as `fail` says. */
  async function statesAfter(
    fail: (signal: AbortSignal | undefined) => Promise<never>,
  ) {
    const client = createClient({
      baseUrl: 'https://hs.example',
      userId: '@me:hs',
    });
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
    const request = vi
      .spyOn(client, 'slidingSync')
      .mockResolvedValueOnce(listReply('p1', 1))
      .mockImplementation((_body, _proxy, signal) => fail(signal));
    const states: string[] = [];
    client.on(ClientEvent.Sync, (state) => states.push(state));
    const { slidingSync } = createSlidingSync(client);
    new SlidingSyncSdk(slidingSync, client, {}, { logger });
    void slidingSync.start();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    return { slidingSync, states, request };
  }

  it('reports a lost connection, which carries no status', async () => {
    const { slidingSync, states } = await statesAfter(() =>
      Promise.reject(new ConnectionError('fetch failed')),
    );

    await vi.waitFor(() => expect(states.at(-1)).toBe(SyncState.Reconnecting));
    slidingSync.stop();
  });

  it('asks for an answer at once after a failed request, so it says soon that it is back', async () => {
    vi.useFakeTimers();
    try {
      let polls = 0;
      const { slidingSync, states, request } = await statesAfter((signal) => {
        polls += 1;
        return polls === 1
          ? Promise.reject(new ConnectionError('fetch failed'))
          : new Promise((_, reject) =>
              signal?.addEventListener('abort', () => reject(signal.reason)),
            );
      });
      request.mockResolvedValueOnce(listReply('p2', 1));
      await vi.advanceTimersByTimeAsync(5_000);
      slidingSync.stop();

      expect(request.mock.calls.map(([body]) => body.timeout)).toEqual([
        0, 20_000, 0, 20_000,
      ]);
      expect(states.at(-1)).toBe(SyncState.Syncing);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not take a request it cancelled itself for a lost connection', async () => {
    const { slidingSync, states } = await statesAfter(
      (signal) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () =>
            reject(new ConnectionError('fetch failed')),
          ),
        ),
    );

    slidingSync.resend();
    slidingSync.stop();
    await new Promise((resolve) => setTimeout(resolve));

    expect(states).not.toContain(SyncState.Reconnecting);
  });

  it('grows the window on each Complete until every room is covered', () => {
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.RequestFinished, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 249]]);
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);
  });

  it('is covered after the first Complete when every room fits the first window', () => {
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 5 });
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);
  });

  it('keeps a covered window when the list shrinks, and widens it when the list grows', () => {
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient, {
      rangeEnd: 249,
    });
    const listData = vi
      .spyOn(ss, 'getListData')
      .mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);

    listData.mockReturnValue({ joinedCount: 30 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 249]]);
    expect(listCovered()).toBe(true);

    listData.mockReturnValue({ joinedCount: 300 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 299]]);
    expect(listCovered()).toBe(false);
  });

  it('a reset forgets that the list was covered', () => {
    const { slidingSync: ss, listCovered } = createSlidingSync(fakeClient);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 5 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);

    ss.emit(
      SlidingSyncEvent.Lifecycle,
      SlidingSyncState.RequestFinished,
      null,
      Object.assign(new Error('unknown pos'), { httpStatus: 400 }),
    );
    expect(listCovered()).toBe(false);
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(listCovered()).toBe(true);
  });

  it('starts from a saved window end and reports the current one', () => {
    const { slidingSync: ss, rangeEnd } = createSlidingSync(fakeClient, {
      rangeEnd: 219,
    });
    expect(ss.getListParams('all_rooms')?.ranges).toEqual([[0, 219]]);
    expect(rangeEnd()).toBe(219);
    vi.spyOn(ss, 'getListData').mockReturnValue({ joinedCount: 250 });
    ss.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, null);
    expect(rangeEnd()).toBe(249);
  });
});

describe('focusRoom', () => {
  it('subscribes only to the focused room, then clears it', () => {
    const { slidingSync: ss }: { slidingSync: SlidingSync } =
      createSlidingSync(fakeClient);
    focusRoom(ss, '!a:x', true);
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!a:x']));
    focusRoom(ss, '!b:x', false);
    expect(ss.getRoomSubscriptions()).toEqual(new Set(['!b:x']));
    focusRoom(ss, null, true);
    expect(ss.getRoomSubscriptions()).toEqual(new Set());
  });

  it('picks the subscription by encryption', () => {
    const { slidingSync: ss } = createSlidingSync(fakeClient);
    const use = vi.spyOn(ss, 'useCustomSubscription');
    focusRoom(ss, '!a:x', true);
    focusRoom(ss, '!b:x', false);
    expect(use).toHaveBeenNthCalledWith(1, '!a:x', 'encrypted');
    expect(use).toHaveBeenNthCalledWith(2, '!b:x', 'unencrypted');
  });
});

describe('sliding sync requests', () => {
  it('names the open room in every request, so its state keeps arriving', async () => {
    const { client, requests } = fakeServer([
      listReply('1', 5),
      listReply('2', 5),
    ]);
    const { slidingSync: ss } = createSlidingSync(client);
    focusRoom(ss, '!a:x', true);
    void ss.start();
    await sent(requests, 3);
    focusRoom(ss, null, false);
    await sent(requests, 4);
    ss.stop();

    for (const request of requests.slice(0, 3)) {
      expect(request.room_subscriptions?.['!a:x']?.required_state).toEqual([
        ['*', '*'],
      ]);
    }
    expect(requests[3].room_subscriptions).toBeUndefined();
  });

  it('subscribes only the last room opened before the server answers', async () => {
    const { client, requests } = fakeServer([]);
    const { slidingSync: ss } = createSlidingSync(client);
    void ss.start();
    await sent(requests, 1);

    focusRoom(ss, '!a:x', true);
    focusRoom(ss, '!b:x', false);
    await sent(requests, 2);
    ss.stop();

    const last = requests.at(-1);
    expect(Object.keys(last?.room_subscriptions ?? {})).toEqual(['!b:x']);
    expect(last?.room_subscriptions?.['!b:x']?.required_state).toContainEqual([
      'm.room.member',
      '$LAZY',
    ]);
    expect(last?.unsubscribe_rooms).toBeUndefined();
  });

  it('after the server forgets the connection, resends the grown window and the open room without a position', async () => {
    const { client, requests } = fakeServer([
      listReply('1', 250),
      listReply('2', 250),
      { httpStatus: 400 },
    ]);
    const { slidingSync: ss } = createSlidingSync(client);
    focusRoom(ss, '!a:x', true);
    void ss.start();
    await sent(requests, 4);
    ss.stop();

    const [first, second, , afterReset] = requests;
    expect(first.room_subscriptions).toHaveProperty(['!a:x']);
    expect(second.room_subscriptions).toHaveProperty(['!a:x']);
    expect(afterReset.pos).toBeUndefined();
    expect(afterReset.lists?.['all_rooms']?.ranges).toEqual([[0, 219]]);
    expect(Object.keys(afterReset.room_subscriptions ?? {})).toEqual(['!a:x']);
  });
});
