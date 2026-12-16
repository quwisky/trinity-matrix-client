import {
  ClientEvent,
  Direction,
  EventType,
  FeatureSupport,
  MatrixError,
  MemoryStore,
  Room,
  SyncState,
  THREAD_RELATION_TYPE,
  Thread,
  createClient,
  threadSupportOf,
  type IPushRules,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  ExtensionState,
  SlidingSync,
  SlidingSyncEvent,
  SlidingSyncState,
  type Extension,
  type MSC3575RoomData,
  type MSC3575SlidingSyncRequest,
} from 'matrix-js-sdk/lib/sliding-sync';
import { logger } from 'matrix-js-sdk/lib/logger';
import { SlidingSyncSdk } from 'matrix-js-sdk/lib/sliding-sync-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '@me:hs';
const ROOM_ID = '!a:hs';
const OTHER_ROOM_ID = '!b:hs';

/** A real client whose sliding sync requests and push rules the test answers. */
function testClient(): MatrixClient {
  const client = createClient({
    baseUrl: 'https://hs.test',
    userId: USER_ID,
    accessToken: 'token',
    deviceId: 'DEVICE',
    store: new MemoryStore(),
  });
  vi.spyOn(client, 'slidingSync').mockImplementation((_body, _proxy, signal) =>
    pendingUntilAborted(signal),
  );
  return client;
}

function pendingUntilAborted(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) =>
    signal?.addEventListener('abort', () => reject(signal.reason)),
  );
}

const running: SlidingSync[] = [];

function slidingSyncFor(client: MatrixClient): SlidingSync {
  const slidingSync = new SlidingSync('', new Map(), {}, client, 1000);
  running.push(slidingSync);
  return slidingSync;
}

/** Wires the SDK's extensions and RoomData listener into `slidingSync`, as `startClient` does. */
function sdkFor(
  slidingSync: SlidingSync,
  client: MatrixClient,
): SlidingSyncSdk {
  return new SlidingSyncSdk(slidingSync, client, {}, { logger });
}

function requestBodies(client: MatrixClient): MSC3575SlidingSyncRequest[] {
  return vi.mocked(client.slidingSync).mock.calls.map(([body]) => body);
}

function openRequests(client: MatrixClient): number {
  return vi
    .mocked(client.slidingSync)
    .mock.calls.filter(([, , signal]) => !signal?.aborted).length;
}

async function requestsAfterStart(
  client: MatrixClient,
  slidingSync: SlidingSync,
  count: number,
): Promise<MSC3575SlidingSyncRequest[]> {
  void slidingSync.start();
  await vi.waitFor(() =>
    expect(client.slidingSync).toHaveBeenCalledTimes(count),
  );
  return requestBodies(client);
}

function spyExtension(): Extension<object, object> {
  return {
    name: () => 'spy',
    when: () => ExtensionState.PreProcess,
    onRequest: vi.fn(async () => ({})),
    onResponse: vi.fn(async () => undefined),
  };
}

function message(eventId: string): MSC3575RoomData['timeline'][number] {
  return {
    event_id: eventId,
    type: 'm.room.message',
    sender: '@other:hs',
    origin_server_ts: 1,
    content: { msgtype: 'm.text', body: 'hello' },
  } as MSC3575RoomData['timeline'][number];
}

function savedRoom(...eventIds: string[]): MSC3575RoomData {
  return {
    name: 'Saved',
    required_state: [],
    timeline: eventIds.map(message),
    prev_batch: 'prev1',
    initial: false,
  } as MSC3575RoomData;
}

function liveEventIds(client: MatrixClient): (string | undefined)[] {
  return (
    client
      .getRoom(ROOM_ID)
      ?.getLiveTimeline()
      .getEvents()
      .map((event) => event.getId()) ?? []
  );
}

/** Replays a saved room holding A and B, then answers the first request with `roomData`. */
async function afterReplayOfAB(
  roomData: Partial<MSC3575RoomData>,
): Promise<MatrixClient> {
  const client = testClient();
  vi.mocked(client.slidingSync).mockResolvedValueOnce({
    pos: 'p2',
    lists: {},
    rooms: {
      [ROOM_ID]: { required_state: [], ...roomData } as MSC3575RoomData,
    },
    extensions: {},
  });
  const slidingSync = slidingSyncFor(client);
  slidingSync.resume({
    pos: 'p1',
    rooms: { [ROOM_ID]: savedRoom('$A', '$B') },
    extensions: {},
  });
  sdkFor(slidingSync, client);
  await slidingSync.replayResumeState();
  expect(liveEventIds(client)).toEqual(['$A', '$B']);
  await requestsAfterStart(client, slidingSync, 2);
  return client;
}

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  running.splice(0).forEach((slidingSync) => slidingSync.stop());
  Thread.setServerSideSupport(FeatureSupport.None);
  Thread.setServerSideListSupport(FeatureSupport.None);
  Thread.setServerSideFwdPaginationSupport(FeatureSupport.None);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const STABLE_THREADS = {
  threads: FeatureSupport.Stable,
  list: FeatureSupport.Stable,
  fwdPagination: FeatureSupport.Stable,
};

/** A real client whose `/versions`, push rules and other requests never answer. */
function startingClient(): MatrixClient {
  // The client logs through its own child loggers, not the muted `logger`.
  for (const level of ['debug', 'info', 'log', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  const client = testClient();
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  vi.spyOn(client, 'getVersions').mockReturnValue(new Promise(() => undefined));
  vi.spyOn(client, 'getPushRules').mockReturnValue(
    new Promise(() => undefined),
  );
  return client;
}

describe('startClient with a resumed sliding sync (matrix-js-sdk patch)', () => {
  let client: MatrixClient;

  afterEach(() => {
    client.stopClient();
    vi.unstubAllGlobals();
  });

  it('starts sliding sync before /versions answers when thread support was saved', async () => {
    client = startingClient();
    vi.spyOn(client, 'doesServerSupportThread').mockReturnValue(
      new Promise(() => undefined),
    );
    const syncStates = vi.fn();
    client.on(ClientEvent.Sync, syncStates);
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {},
      threadSupport: STABLE_THREADS,
    });

    await client.startClient({ slidingSync });

    await vi.waitFor(() =>
      expect(syncStates).toHaveBeenCalledWith(
        SyncState.Prepared,
        null,
        expect.objectContaining({ fromCache: true }),
      ),
    );
    expect(liveEventIds(client)).toEqual(['$saved']);
    expect(client.serverThreadSupport).toEqual(STABLE_THREADS);
  });

  it("keeps each client's thread support to itself", async () => {
    const none = {
      threads: FeatureSupport.None,
      list: FeatureSupport.None,
      fwdPagination: FeatureSupport.None,
    };
    client = startingClient();
    const other = startingClient();
    for (const [account, support] of [
      [client, STABLE_THREADS],
      [other, none],
    ] as const) {
      vi.spyOn(account, 'doesServerSupportThread').mockReturnValue(
        new Promise(() => undefined),
      );
      const slidingSync = slidingSyncFor(account);
      slidingSync.resume({ rooms: {}, extensions: {}, threadSupport: support });
      await account.startClient({ slidingSync });
    }

    try {
      expect(threadSupportOf(client)).toEqual(STABLE_THREADS);
      expect(threadSupportOf(other)).toEqual(none);
      expect(Thread.hasServerSideSupport).toBe(FeatureSupport.None);
      // A server without thread support must not switch the shared relation names.
      expect(THREAD_RELATION_TYPE.name).toBe('m.thread');
      const threadOf = (account: MatrixClient) =>
        new Thread('$root', undefined, {
          room: new Room(ROOM_ID, account, USER_ID),
          client: account,
        });
      expect(threadOf(client).initialEventsFetched).toBe(false);
      expect(threadOf(other).initialEventsFetched).toBe(true);
    } finally {
      other.stopClient();
    }
  });

  it('waits for /versions without saved thread support', async () => {
    client = startingClient();
    vi.spyOn(client, 'doesServerSupportThread').mockReturnValue(
      new Promise(() => undefined),
    );
    const syncStates = vi.fn();
    client.on(ClientEvent.Sync, syncStates);
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {},
    });

    void client.startClient({ slidingSync });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(syncStates).not.toHaveBeenCalled();
    expect(client.getRoom(ROOM_ID)).toBeNull();
  });

  it('a pause before the first request holds sliding sync until it starts', async () => {
    client = startingClient();
    vi.spyOn(client, 'doesServerSupportThread').mockReturnValue(
      new Promise(() => undefined),
    );
    vi.mocked(client.getPushRules).mockResolvedValue({ global: {} });
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      rooms: {},
      extensions: {},
      threadSupport: STABLE_THREADS,
    });

    void client.startClient({ slidingSync });
    slidingSync.pause();
    await vi.waitFor(() => expect(client.pushRules).toEqual({ global: {} }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.slidingSync).not.toHaveBeenCalled();

    void slidingSync.start();
    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.slidingSync).toHaveBeenCalledOnce();
  });

  it('a start while push rules are pending waits for them', async () => {
    client = startingClient();
    let answerPushRules!: (rules: IPushRules) => void;
    vi.mocked(client.getPushRules).mockReturnValue(
      new Promise((resolve) => (answerPushRules = resolve)),
    );
    const pushRulesAtRequest = vi.fn();
    vi.mocked(client.slidingSync).mockImplementation(
      (_body, _proxy, signal) => {
        pushRulesAtRequest(client.pushRules);
        return pendingUntilAborted(signal);
      },
    );
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      rooms: {},
      extensions: {},
      threadSupport: STABLE_THREADS,
    });

    await client.startClient({ slidingSync });
    slidingSync.pause();
    void slidingSync.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.slidingSync).not.toHaveBeenCalled();

    answerPushRules({ global: {} });
    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pushRulesAtRequest).toHaveBeenCalledExactlyOnceWith({ global: {} });
    expect(openRequests(client)).toBe(1);
  });

  it('a start during the replay processes the saved rooms first', async () => {
    client = startingClient();
    vi.mocked(client.getPushRules).mockResolvedValue({ global: {} });
    vi.mocked(client.slidingSync).mockResolvedValueOnce({
      pos: 'p2',
      lists: {},
      rooms: { [OTHER_ROOM_ID]: savedRoom('$live') },
      extensions: {},
    });
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {},
      threadSupport: STABLE_THREADS,
    });
    const processed: string[] = [];
    let finishReplay!: () => void;
    slidingSync.on(SlidingSyncEvent.RoomData, async (roomId: string) => {
      if (roomId === ROOM_ID) {
        await new Promise<void>((resolve) => (finishReplay = resolve));
      }
      processed.push(roomId);
    });

    await client.startClient({ slidingSync });
    slidingSync.pause();
    void slidingSync.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.slidingSync).not.toHaveBeenCalled();

    finishReplay();
    await vi.waitFor(() => expect(processed).toEqual([ROOM_ID, OTHER_ROOM_ID]));
    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.slidingSync).toHaveBeenCalledTimes(2);
  });

  it('a later /versions answer replaces the saved thread support', async () => {
    client = startingClient();
    vi.mocked(client.getVersions).mockResolvedValue({
      versions: [],
      unstable_features: {},
    });
    let answer!: (support: typeof STABLE_THREADS) => void;
    vi.spyOn(client, 'doesServerSupportThread').mockReturnValue(
      new Promise((resolve) => (answer = resolve)),
    );
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      rooms: {},
      extensions: {},
      threadSupport: STABLE_THREADS,
    });

    await client.startClient({ slidingSync });
    expect(client.serverThreadSupport).toEqual(STABLE_THREADS);
    answer({
      threads: FeatureSupport.None,
      list: FeatureSupport.None,
      fwdPagination: FeatureSupport.None,
    });

    await vi.waitFor(() =>
      expect(client.serverThreadSupport).toEqual({
        threads: FeatureSupport.None,
        list: FeatureSupport.None,
        fwdPagination: FeatureSupport.None,
      }),
    );
  });
});

describe('SlidingSync resume (matrix-js-sdk patch)', () => {
  it('sends the resumed pos on the first request', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    const extension = spyExtension();
    slidingSync.registerExtension(extension);
    slidingSync.resume({ pos: 'p1', rooms: {}, extensions: {} });

    const [first] = await requestsAfterStart(client, slidingSync, 1);

    expect(first.pos).toBe('p1');
    expect(extension.onRequest).toHaveBeenCalledWith(false);
  });

  it('sends no pos without a resume', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    const extension = spyExtension();
    slidingSync.registerExtension(extension);

    const [first] = await requestsAfterStart(client, slidingSync, 1);

    expect(first.pos).toBeUndefined();
    expect(extension.onRequest).toHaveBeenCalledWith(true);
  });

  it('a 400 drops the resumed pos', async () => {
    const client = testClient();
    vi.mocked(client.slidingSync).mockRejectedValueOnce({ httpStatus: 400 });
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({ pos: 'p1', rooms: {}, extensions: {} });

    const [first, second] = await requestsAfterStart(client, slidingSync, 2);

    expect(first.pos).toBe('p1');
    expect(second.pos).toBeUndefined();
  });

  it('restores the to-device since', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      toDeviceSince: 's9',
      rooms: {},
      extensions: {},
    });
    sdkFor(slidingSync, client);

    const [first] = await requestsAfterStart(client, slidingSync, 1);

    expect(first.extensions).toMatchObject({ to_device: { since: 's9' } });
  });

  it('replays rooms and emits a cached PREPARED before push rules', async () => {
    const client = testClient();
    vi.spyOn(client, 'getPushRules').mockReturnValue(
      new Promise(() => undefined),
    );
    const syncStates = vi.fn();
    client.on(ClientEvent.Sync, syncStates);
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {},
    });
    const sdk = sdkFor(slidingSync, client);

    void sdk.sync();

    await vi.waitFor(() => expect(syncStates).toHaveBeenCalledTimes(1));
    const liveTimeline = client.getRoom(ROOM_ID)?.getLiveTimeline();
    expect(liveTimeline?.getEvents().map((event) => event.getId())).toContain(
      '$saved',
    );
    expect(liveTimeline?.getPaginationToken(Direction.Backward)).toBe('prev1');
    expect(syncStates).toHaveBeenCalledWith(
      SyncState.Prepared,
      null,
      expect.objectContaining({ fromCache: true }),
    );
    expect(syncStates.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(client.getPushRules).mock.invocationCallOrder[0],
    );
    expect(client.slidingSync).not.toHaveBeenCalled();
  });

  it('replayed account data reaches the client', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    const direct = { '@other:hs': [ROOM_ID] };
    slidingSync.resume({
      pos: 'p1',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {
        account_data: {
          global: [{ type: EventType.Direct, content: direct }],
          rooms: {},
        },
      },
    });
    sdkFor(slidingSync, client);

    await slidingSync.replayResumeState();

    expect(client.getAccountData(EventType.Direct)?.getContent()).toEqual(
      direct,
    );
  });

  it('never feeds saved data to PreProcess extensions', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    const extension = spyExtension();
    slidingSync.registerExtension(extension);
    slidingSync.resume({ rooms: {}, extensions: { spy: { events: [] } } });

    await slidingSync.replayResumeState();

    expect(extension.onResponse).not.toHaveBeenCalled();
  });

  it('a failing replay still syncs, without the resumed pos', async () => {
    const client = testClient();
    vi.spyOn(client, 'getPushRules').mockResolvedValue({ global: {} });
    const replayError = vi
      .spyOn(logger, 'error')
      .mockImplementation(() => undefined);
    const slidingSync = slidingSyncFor(client);
    const extension = spyExtension();
    slidingSync.registerExtension(extension);
    slidingSync.resume({
      pos: 'p1',
      toDeviceSince: 's9',
      rooms: {},
      extensions: {
        account_data: { global: [], rooms: { [ROOM_ID]: 'not events' } },
      },
    });
    const sdk = sdkFor(slidingSync, client);

    void sdk.sync();

    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalledTimes(1));
    const [first] = requestBodies(client);
    expect(first.pos).toBeUndefined();
    expect(first.extensions).toMatchObject({ to_device: { since: 's9' } });
    expect(extension.onRequest).toHaveBeenCalledWith(true);
    expect(replayError).toHaveBeenCalled();
  });

  it('replays only once', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    slidingSync.resume({
      pos: 'p1',
      toDeviceSince: 's9',
      rooms: { [ROOM_ID]: savedRoom('$saved') },
      extensions: {},
    });
    sdkFor(slidingSync, client);

    await expect(slidingSync.replayResumeState()).resolves.toBe(true);
    await expect(slidingSync.replayResumeState()).resolves.toBe(false);
    expect(slidingSync.getResumeState()).toMatchObject({
      pos: 'p1',
      toDeviceSince: 's9',
      rooms: {},
      extensions: {},
    });
  });

  it('retries push rules with backoff capped at five seconds', async () => {
    vi.useFakeTimers();
    const client = testClient();
    const failure = new Error('offline');
    const start = Date.now();
    const callTimes: number[] = [];
    vi.spyOn(client, 'getPushRules').mockImplementation(async () => {
      callTimes.push(Date.now() - start);
      if (callTimes.length <= 5) throw failure;
      return { global: {} };
    });
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const syncStates = vi.fn();
    client.on(ClientEvent.Sync, syncStates);
    const sdk = sdkFor(slidingSyncFor(client), client);

    void sdk.sync();

    await vi.advanceTimersByTimeAsync(0);
    expect(syncStates).toHaveBeenCalledWith(SyncState.Error, null, {
      error: failure,
    });
    await vi.advanceTimersByTimeAsync(16_999);
    expect(callTimes).toEqual([0, 1000, 3000, 7000, 12_000]);
    expect(client.slidingSync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(callTimes).toEqual([0, 1000, 3000, 7000, 12_000, 17_000]);
    expect(client.slidingSync).toHaveBeenCalledTimes(1);
  });

  it('stops retrying push rules once stopped', async () => {
    vi.useFakeTimers();
    const client = testClient();
    vi.spyOn(client, 'getPushRules').mockRejectedValue(new Error('offline'));
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const sdk = sdkFor(slidingSyncFor(client), client);

    const sync = sdk.sync();
    await vi.advanceTimersByTimeAsync(0);
    sdk.stop();
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(sync).resolves.toBeUndefined();
    expect(client.getPushRules).toHaveBeenCalledTimes(1);
    expect(client.slidingSync).not.toHaveBeenCalled();
  });

  it('a later start still polls after the preparation failed', async () => {
    const client = testClient();
    vi.spyOn(client, 'getPushRules').mockRejectedValue(new Error('offline'));
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    client.on(ClientEvent.Sync, (state) => {
      if (state === SyncState.Error) throw new Error('listener failed');
    });
    const slidingSync = slidingSyncFor(client);
    const sdk = sdkFor(slidingSync, client);
    await expect(sdk.sync()).rejects.toThrow('listener failed');

    const restartFailed = vi.fn();
    slidingSync.start().catch(restartFailed);

    await vi.waitFor(() => expect(client.slidingSync).toHaveBeenCalledOnce());
    expect(restartFailed).not.toHaveBeenCalled();
  });

  it('stops on M_UNKNOWN_TOKEN', async () => {
    vi.useFakeTimers();
    const client = testClient();
    vi.spyOn(client, 'getPushRules').mockRejectedValue(
      new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }),
    );
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const sdk = sdkFor(slidingSyncFor(client), client);

    const sync = sdk.sync();
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(sync).resolves.toBeUndefined();
    expect(client.getPushRules).toHaveBeenCalledTimes(1);
    expect(client.slidingSync).not.toHaveBeenCalled();
  });

  it.each([
    ['', false],
    [' (initial resend)', true],
  ])(
    'a limited response with no known event resets the live timeline%s',
    async (_label, initial) => {
      const client = await afterReplayOfAB({
        initial,
        limited: true,
        prev_batch: 'pb',
        timeline: [message('$Z')],
      });

      await vi.waitFor(() => expect(liveEventIds(client)).toEqual(['$Z']));
      expect(
        client
          .getRoom(ROOM_ID)
          ?.getLiveTimeline()
          .getPaginationToken(Direction.Backward),
      ).toBe('pb');
    },
  );

  it('a limited response that overlaps keeps the timeline', async () => {
    const client = await afterReplayOfAB({
      limited: true,
      timeline: [message('$B'), message('$C')],
    });

    await vi.waitFor(() =>
      expect(liveEventIds(client)).toEqual(['$A', '$B', '$C']),
    );
  });
});

describe('SlidingSync pause (matrix-js-sdk patch)', () => {
  function response(
    pos: string,
    rooms: Record<string, MSC3575RoomData> = {},
  ): Awaited<ReturnType<MatrixClient['slidingSync']>> {
    return { pos, lists: {}, rooms, extensions: {} };
  }

  /** Starts after a first response with `p1`, while the second request is open. */
  async function pollingAfterP1(): Promise<{
    client: MatrixClient;
    slidingSync: SlidingSync;
  }> {
    const client = testClient();
    vi.mocked(client.slidingSync).mockResolvedValueOnce(response('p1'));
    const slidingSync = slidingSyncFor(client);
    await requestsAfterStart(client, slidingSync, 2);
    return { client, slidingSync };
  }

  it('pause aborts the open request and sends nothing more', async () => {
    const { client, slidingSync } = await pollingAfterP1();
    vi.useFakeTimers();

    slidingSync.pause();
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.mocked(client.slidingSync).mock.calls[1][2]?.aborted).toBe(true);
    expect(client.slidingSync).toHaveBeenCalledTimes(2);
  });

  it('start after pause continues from the last pos', async () => {
    const { client, slidingSync } = await pollingAfterP1();

    slidingSync.pause();
    const third = (await requestsAfterStart(client, slidingSync, 3))[2];

    expect(third.pos).toBe('p1');
  });

  it('the first request after a restart catches up at once', async () => {
    const { client, slidingSync } = await pollingAfterP1();

    slidingSync.pause();
    vi.mocked(client.slidingSync).mockResolvedValueOnce(response('p2'));
    const timeouts = (await requestsAfterStart(client, slidingSync, 4)).map(
      (body) => body.timeout,
    );

    expect(timeouts).toEqual([0, 1000, 0, 1000]);
  });

  it.each([
    ['fresh', undefined],
    ['resumed', 'p1'],
  ])('a %s first start catches up at once', async (_label, pos) => {
    const client = testClient();
    vi.mocked(client.slidingSync).mockResolvedValueOnce(response('p2'));
    const slidingSync = slidingSyncFor(client);
    if (pos) slidingSync.resume({ pos, rooms: {}, extensions: {} });

    const timeouts = (await requestsAfterStart(client, slidingSync, 2)).map(
      (body) => body.timeout,
    );

    expect(timeouts).toEqual([0, 1000]);
  });

  it('sends the catch-up timeout of 0 to the server', async () => {
    const client = testClient();
    vi.mocked(client.slidingSync).mockRestore();
    const authedRequest = vi
      .spyOn(client.http, 'authedRequest')
      .mockImplementation((_method, _path, _query, _body, opts) =>
        pendingUntilAborted(opts?.abortSignal),
      );

    void slidingSyncFor(client).start();

    await vi.waitFor(() => expect(authedRequest).toHaveBeenCalledOnce());
    expect(authedRequest.mock.calls[0][2]).toEqual({ timeout: 0 });
  });

  it('listeners survive a pause', async () => {
    const { client, slidingSync } = await pollingAfterP1();
    const lifecycle = vi.fn();
    slidingSync.on(SlidingSyncEvent.Lifecycle, lifecycle);

    slidingSync.pause();
    vi.mocked(client.slidingSync).mockResolvedValueOnce(response('p2'));
    void slidingSync.start();

    await vi.waitFor(() =>
      expect(lifecycle).toHaveBeenCalledWith(
        SlidingSyncState.Complete,
        expect.objectContaining({ pos: 'p2' }),
        undefined,
      ),
    );
  });

  it('a quick pause and start keeps one loop', async () => {
    const client = testClient();
    vi.mocked(client.slidingSync).mockResolvedValueOnce(
      response('p1', { [ROOM_ID]: savedRoom('$A') }),
    );
    const slidingSync = slidingSyncFor(client);
    let releaseRoom!: () => void;
    const roomData = vi.fn(
      () => new Promise<void>((resolve) => (releaseRoom = resolve)),
    );
    slidingSync.on(SlidingSyncEvent.RoomData, roomData);
    void slidingSync.start();
    await vi.waitFor(() => expect(roomData).toHaveBeenCalled());
    vi.useFakeTimers();

    slidingSync.pause();
    void slidingSync.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.slidingSync).toHaveBeenCalledTimes(1);
    releaseRoom();
    await vi.advanceTimersByTimeAsync(0);

    expect(client.slidingSync).toHaveBeenCalledTimes(2);
    expect(openRequests(client)).toBe(1);
  });

  it('a restart while a response arrives sends its pos', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    vi.mocked(client.slidingSync).mockImplementationOnce(() => {
      const arriving = Promise.resolve(response('p1'));
      // Runs before the loop's own continuation, as when a thawed WebView resumes sync.
      void arriving.then(() => {
        slidingSync.pause();
        void slidingSync.start();
      });
      return arriving;
    });

    const [, second] = await requestsAfterStart(client, slidingSync, 2);

    expect(second.pos).toBe('p1');
    expect(openRequests(client)).toBe(1);
  });

  it('a pause while the request is built sends nothing from the paused loop', async () => {
    const client = testClient();
    const slidingSync = slidingSyncFor(client);
    const extension = spyExtension();
    let releaseRequest!: () => void;
    vi.mocked(extension.onRequest).mockImplementationOnce(
      () => new Promise((resolve) => (releaseRequest = () => resolve({}))),
    );
    slidingSync.registerExtension(extension);
    void slidingSync.start();
    await vi.waitFor(() => expect(extension.onRequest).toHaveBeenCalled());
    vi.useFakeTimers();

    slidingSync.pause();
    void slidingSync.start();
    releaseRequest();
    await vi.advanceTimersByTimeAsync(0);

    expect(client.slidingSync).toHaveBeenCalledTimes(1);
    expect(openRequests(client)).toBe(1);
  });

  it('a 400 after a restart drops the pos', async () => {
    const { client, slidingSync } = await pollingAfterP1();

    slidingSync.pause();
    vi.mocked(client.slidingSync).mockRejectedValueOnce({ httpStatus: 400 });
    const [, , third, fourth] = await requestsAfterStart(
      client,
      slidingSync,
      4,
    );

    expect(third.pos).toBe('p1');
    expect(fourth.pos).toBeUndefined();
  });

  it('stop after pause is still final', async () => {
    const { client, slidingSync } = await pollingAfterP1();
    vi.useFakeTimers();

    slidingSync.pause();
    slidingSync.stop();
    void slidingSync.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(client.slidingSync).toHaveBeenCalledTimes(2);
  });
});
