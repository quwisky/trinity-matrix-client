import {
  ConnectionError,
  EventStatus,
  MatrixError,
  ClientEvent,
  MatrixEvent,
  Room,
  RoomEvent,
  SyncState,
  createClient,
  type MatrixClient,
} from 'matrix-js-sdk';
import { isWaitingToSend, markKeptWaiting } from '@trinity/util/matrix';
import { describe, expect, it, vi } from 'vitest';
import {
  PAUSED_LOOP_EXIT_TIMEOUT_MS,
  keepEchoesOverResets,
  pauseClientSync,
  resendWaitingEchoes,
  resumeClientSync,
} from './outgoing-work';

const ME = '@me:hs';

function waiting(body: string): MatrixEvent {
  const event = new MatrixEvent({
    type: 'm.room.message',
    origin_server_ts: Date.now() - 60_000,
    content: { msgtype: 'm.text', body },
  });
  event.status = EventStatus.NOT_SENT;
  event.error = new ConnectionError('offline') as never;
  return event;
}

/** A room; `inFlight` stands in for the SDK's `txnToEvent`, the only list of a thread echo. */
function room(
  roomId: string,
  events: MatrixEvent[],
  inFlight: MatrixEvent[] = [],
) {
  return {
    roomId,
    txnToEvent: new Map(inFlight.map((event, i) => [`txn${i}`, event])),
    state: { getStateEvents: (): object | null => null },
    getLiveTimeline() {
      return { getEvents: () => events, getState: () => this.state };
    },
    getThreads: () => [],
    myUserId: ME,
    getMyMembership: () => 'join',
    getMember: (): object | null => null,
    emit: vi.fn(),
  };
}

function client(
  rooms: ReturnType<typeof room>[],
  resendEvent: (event: MatrixEvent) => Promise<unknown>,
) {
  return {
    getRooms: () => rooms,
    resendEvent: vi.fn(resendEvent),
  };
}

const run = (fake: ReturnType<typeof client>, live = () => true) =>
  resendWaitingEchoes(fake as unknown as MatrixClient, live);

describe('resendWaitingEchoes', () => {
  it('skips a cancelled echo', async () => {
    const echo = waiting('gone');
    const fake = client([room('!r:hs', [echo])], () => Promise.resolve());
    echo.status = EventStatus.CANCELLED;

    await run(fake);

    expect(fake.resendEvent).not.toHaveBeenCalled();
  });

  it("resends a room's echoes in timeline order, one at a time", async () => {
    const first = waiting('one');
    const second = waiting('two');
    let release!: () => void;
    const fake = client([room('!r:hs', [first, second])], (event) =>
      event === first
        ? new Promise<void>((resolve) => (release = resolve))
        : Promise.resolve(),
    );

    const done = run(fake);
    await Promise.resolve();
    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
    ]);

    release();
    await done;
    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
      second,
    ]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['sent', () => Promise.resolve()],
    ['failed', () => Promise.reject(new ConnectionError('offline again'))],
  ])(
    'puts echoes %s again after what arrived while they waited, still in send order',
    async (_, send) => {
      const first = waiting('one');
      const second = waiting('two');
      first.event.event_id = '~!r:hs:1';
      second.event.event_id = '~!r:hs:2';
      const arrived = new MatrixEvent({
        type: 'm.room.message',
        event_id: '$arrived',
        content: { msgtype: 'm.text', body: 'later' },
      });
      const events = [first, second, arrived];
      const fake = client([room('!r:hs', events)], send);
      fake.getRooms()[0].getLiveTimeline = () =>
        ({
          getEvents: () => events,
          getState: () => ({ getStateEvents: () => null }),
          removeEvent: (id: string) => {
            const at = events.findIndex((e) => e.getId() === id);
            return at < 0 ? null : events.splice(at, 1)[0];
          },
          addEvent: (e: MatrixEvent) => void events.push(e),
        }) as never;

      await run(fake);

      expect(events.map((e) => e.getId())).toEqual([
        '$arrived',
        '~!r:hs:1',
        '~!r:hs:2',
      ]);
    },
  );

  it('skips an echo whose status changed before its turn', async () => {
    const first = waiting('one');
    const second = waiting('two');
    const fake = client([room('!r:hs', [first, second])], async (event) => {
      // A manual Retry of the second one won the race while the first was sending.
      if (event === first) second.status = EventStatus.SENDING;
    });

    await run(fake);

    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
    ]);
  });

  it('an echo that fails again with ConnectionError stays waiting for the next reconnect', async () => {
    const [first, second, third] = ['one', 'two', 'three'].map(waiting);
    const other = waiting('elsewhere');
    const fake = client(
      [room('!r:hs', [first, second, third]), room('!o:hs', [other])],
      async (event) => {
        if (event === first) throw new ConnectionError('offline again');
      },
    );

    await expect(run(fake)).resolves.toBe(true);

    // The rest of the room waits behind it, so its order holds.
    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
      other,
    ]);
    expect(first.status).toBe(EventStatus.NOT_SENT);
  });

  it("ends a room's pass at a rate limit, leaving other rooms going", async () => {
    const [first, second] = ['one', 'two'].map(waiting);
    const other = waiting('elsewhere');
    const fake = client(
      [room('!r:hs', [first, second]), room('!o:hs', [other])],
      async (event) => {
        if (event === first) {
          throw new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429);
        }
      },
    );

    await expect(run(fake)).resolves.toBe(true);

    // The next sync tick picks the room up again, in order.
    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
      other,
    ]);
  });

  it('carries on past an echo the server refuses', async () => {
    const first = waiting('one');
    const second = waiting('two');
    const fake = client([room('!r:hs', [first, second])], async (event) => {
      if (event === first)
        throw new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    });

    await run(fake);

    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
      second,
    ]);
  });

  it('stops once the account is no longer live', async () => {
    const first = waiting('one');
    const second = waiting('two');
    let live = true;
    const fake = client([room('!r:hs', [first, second])], async () => {
      live = false;
    });

    await run(fake, () => live);

    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      first,
    ]);
  });

  it('resends a thread echo that only the in-flight map lists, in send order', async () => {
    const main = waiting('main');
    const reply = waiting('in a thread');
    const fake = client(
      [room('!r:hs', [main], [main, reply])],
      async () => undefined,
    );

    await run(fake);

    expect(fake.resendEvent.mock.calls.map(([event]) => event)).toEqual([
      main,
      reply,
    ]);
  });

  it('resends each room independently', async () => {
    const a = waiting('a');
    const b = waiting('b');
    const fake = client(
      [room('!a:hs', [a]), room('!b:hs', [b])],
      () => new Promise<void>(() => undefined),
    );

    void run(fake);
    await Promise.resolve();

    expect(fake.resendEvent).toHaveBeenCalledTimes(2);
  });
});

describe('a waiting message that may no longer be wanted', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const membership = (over: object, ts = Date.now()) => ({
    events: {
      member: new MatrixEvent({
        type: 'm.room.member',
        state_key: ME,
        origin_server_ts: ts,
        content: { membership: 'join' },
        ...over,
      }),
    },
  });
  const joinedAfter = (previous?: string) =>
    membership({
      unsigned: previous ? { prev_content: { membership: previous } } : {},
    });

  async function resentIn(over: object, writtenAgo = 60_000) {
    const event = waiting('old');
    event.event.origin_server_ts = Date.now() - writtenAgo;
    const target = { ...room('!r:hs', [event]), ...over };
    const fake = client([target], () => Promise.resolve());
    await run(fake);
    return { event, target, sent: fake.resendEvent.mock.calls.length };
  }

  it.each<[string, object, number?]>([
    ['the person left the room', { getMyMembership: () => 'leave' }],
    [
      'the room was replaced',
      { state: { getStateEvents: () => new MatrixEvent({}) } },
    ],
    ['the person joined again', { getMember: () => joinedAfter('leave') }],
    ['it cannot tell why they joined', { getMember: () => joinedAfter() }],
    ['it is a day old', {}, DAY],
  ])('is left to Retry when %s', async (_, over, writtenAgo) => {
    const { event, target, sent } = await resentIn(over, writtenAgo);

    expect(sent).toBe(0);
    expect(isWaitingToSend(event)).toBe(false);
    expect(target.emit).toHaveBeenCalledOnce();
  });

  it.each([
    ['only changed their name', joinedAfter('join')],
    ['joined before it was written', membership({}, 1)],
  ])('goes out when the person %s', async (_, member) => {
    expect((await resentIn({ getMember: () => member })).sent).toBe(1);
  });

  // The homeserver stamps the join, this device the message.
  const MINUTE = 60_000;
  const joinedAgo = (ago: number, serverAhead: number) =>
    membership(
      { unsigned: { age: ago, prev_content: { membership: 'leave' } } },
      Date.now() - ago + serverAhead,
    );

  it('goes out after an earlier join when the device clock is behind', async () => {
    const getMember = () => joinedAgo(3 * MINUTE, 5 * MINUTE);
    expect((await resentIn({ getMember }, MINUTE)).sent).toBe(1);
  });

  it('is left to Retry after a later join when the device clock is ahead', async () => {
    const getMember = () => joinedAgo(MINUTE, -5 * MINUTE);
    expect((await resentIn({ getMember }, 3 * MINUTE)).sent).toBe(0);
  });

  it('goes out when the device clock was set back a little', async () => {
    expect((await resentIn({}, -MINUTE)).sent).toBe(1);
  });
});

describe('resending a message kept over a restart', () => {
  type Page = { chunk: object[]; end?: string };
  const OLD = { event_id: '$old' };
  const OTHER = { event_id: '$other' };
  const COPY = {
    event_id: '$sent',
    type: 'm.room.message',
    sender: ME,
    unsigned: { transaction_id: 'txn-1' },
  };
  const own = (over: object) => ({ event_id: '$own', sender: ME, ...over });

  function kept(sentAt = Date.now() - 60_000) {
    const event = waiting('kept');
    event.event.origin_server_ts = sentAt;
    event.setTxnId('txn-1');
    markKeptWaiting(event, '$old');
    return event;
  }

  function fakeFor(event: MatrixEvent, history: () => Promise<Page>) {
    const target = room('!r:hs', [event]);
    return {
      ...client([target], () => Promise.resolve()),
      emit: target.emit,
      createMessagesRequest: vi.fn(history),
      cancelPendingEvent: vi.fn((echo: MatrixEvent) =>
        echo.setStatus(EventStatus.CANCELLED),
      ),
    };
  }

  async function resent(event: MatrixEvent, history: () => Promise<Page>) {
    const fake = fakeFor(event, history);
    await run(fake);
    return { ...fake, sent: fake.resendEvent.mock.calls.length };
  }
  const pages = (...list: Page[]) => {
    const left = [...list];
    return () => Promise.resolve(left.shift() ?? { chunk: [OTHER], end: 'x' });
  };

  it.each([
    ['back to the event before it', pages({ chunk: [OTHER, OLD], end: 'a' })],
    [
      'over several pages',
      pages({ chunk: [OTHER], end: 'a' }, { chunk: [OLD], end: 'b' }),
    ],
    [
      'past what cannot be the message',
      pages({
        chunk: [
          own({
            type: 'm.room.message',
            unsigned: { transaction_id: 'txn-0' },
          }),
          { ...COPY, sender: '@bob:hs' },
          { event_id: '$bob', type: 'm.room.message', sender: '@bob:hs' },
          own({
            type: 'm.room.member',
            state_key: ME,
            content: { membership: 'join' },
            unsigned: { prev_content: { membership: 'join' } },
          }),
          OLD,
        ],
      }),
    ],
  ])('sends it when the history has no copy, read %s', async (_, history) => {
    expect((await resent(kept(), history)).sent).toBe(1);
  });

  it('sends it on what the history says, whatever the cached join says', async () => {
    const event = kept();
    const fake = fakeFor(event, pages({ chunk: [OLD] }));
    const [target] = fake.getRooms();
    Object.assign(target, {
      getMember: () => ({
        events: {
          member: new MatrixEvent({
            type: 'm.room.member',
            state_key: ME,
            origin_server_ts: Date.now(),
            content: { membership: 'join' },
          }),
        },
      }),
    });

    await run(fake);

    expect(fake.resendEvent).toHaveBeenCalledOnce();
  });

  it('lets go of it when the history has a copy', async () => {
    const event = kept();
    const { sent } = await resent(event, pages({ chunk: [COPY, OLD] }));

    expect(sent).toBe(0);
    expect(event.status).toBe(EventStatus.CANCELLED);
  });

  it.each([
    ['the history does not reach back far enough', kept, pages()],
    [
      'the history ends before the event it knew',
      kept,
      pages({ chunk: [OTHER] }),
    ],
    ...['m.room.message', 'm.room.encrypted'].map(
      (type): [string, typeof kept, ReturnType<typeof pages>] => [
        `an own ${type} names no transaction`,
        kept,
        pages({ chunk: [own({ type }), OLD] }),
      ],
    ),
    [
      'an own deleted message names no transaction',
      kept,
      pages({
        chunk: [
          own({
            type: 'm.room.message',
            content: {},
            unsigned: { redacted_because: {} },
          }),
          OLD,
        ],
      }),
    ],
    [
      'the person was removed and joined again',
      kept,
      pages({
        chunk: [
          own({
            type: 'm.room.member',
            state_key: ME,
            content: { membership: 'join' },
            unsigned: { prev_content: { membership: 'leave' } },
          }),
          {
            type: 'm.room.member',
            sender: '@admin:hs',
            state_key: ME,
            content: { membership: 'leave' },
          },
          OLD,
        ],
      }),
    ],
    [
      'the history is refused',
      kept,
      () => Promise.reject(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
    ],
    [
      'it is a day old',
      () => kept(Date.now() - 24 * 60 * 60 * 1000),
      pages({ chunk: [OLD] }),
    ],
  ])('leaves it to Retry when %s', async (_, make, history) => {
    const event = make();
    const { sent, emit } = await resent(event, history);

    expect(sent).toBe(0);
    expect(event.status).toBe(EventStatus.NOT_SENT);
    expect(isWaitingToSend(event)).toBe(false);
    expect(emit).toHaveBeenCalledOnce();
  });

  it('keeps it waiting while the homeserver cannot be asked', async () => {
    const event = kept();
    const { sent } = await resent(event, () =>
      Promise.reject(new ConnectionError('offline')),
    );

    expect(sent).toBe(0);
    expect(isWaitingToSend(event)).toBe(true);
  });

  it.each<[string, EventStatus | null, Error]>([
    [
      'a Retry got it sent',
      EventStatus.SENT,
      new MatrixError({ errcode: 'M_UNKNOWN' }, 500),
    ],
    [
      'a Retry is sending it',
      EventStatus.SENDING,
      new MatrixError({ errcode: 'M_FORBIDDEN' }, 403),
    ],
    [
      'a sync brought it',
      null,
      new MatrixError({ errcode: 'M_FORBIDDEN' }, 403),
    ],
  ])('leaves it alone when %s before the check fails', async (_, to, error) => {
    const event = kept();
    const { emit } = await resent(event, () => {
      event.setStatus(to);
      return Promise.reject(error);
    });

    expect(event.status).toBe(to);
    expect(emit).not.toHaveBeenCalled();
  });

  it('changes nothing when the account ended before the check fails', async () => {
    const event = kept();
    let live = true;
    const fake = fakeFor(event, () => {
      live = false;
      return Promise.reject(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403));
    });

    await run(fake, () => live);

    expect(isWaitingToSend(event)).toBe(true);
  });

  it('asks again before each attempt after one that failed for now', async () => {
    const event = kept();
    const fake = fakeFor(event, pages({ chunk: [OLD] }, { chunk: [COPY] }));
    fake.resendEvent.mockImplementationOnce(() => {
      event.error = new ConnectionError('answer lost') as never;
      return Promise.reject(event.error);
    });

    await run(fake);
    await run(fake);

    expect(fake.resendEvent).toHaveBeenCalledOnce();
    expect(event.status).toBe(EventStatus.CANCELLED);
  });

  it('does not send one deleted while the homeserver was asked', async () => {
    const event = kept();
    const { sent } = await resent(event, () => {
      event.setStatus(EventStatus.CANCELLED);
      return Promise.resolve({ chunk: [OLD] });
    });

    expect(sent).toBe(0);
  });
});

describe('pausing and resuming a real sync loop', () => {
  /**
   * A client on a fake homeserver: the first `/sync` answers `s1`, every later one waits until
   * it is aborted unless `respond` answers it first. `syncs` lists each `/sync` request's query.
   */
  function fakeServerClient() {
    const syncs: URLSearchParams[] = [];
    const pending: ((body: unknown) => void)[] = [];
    /** `pushRulesFail`: push rules answer 500; `versionsHang`: `/versions` waits until aborted. */
    const server = { pushRulesFail: false, versionsHang: false };
    const hang = (init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        ),
      );
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const fetchFn = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/versions'))
        return server.versionsHang ? hang(init) : json({ versions: ['v1.11'] });
      if (url.pathname.includes('/pushrules'))
        return server.pushRulesFail
          ? json({ errcode: 'M_UNKNOWN' }, 500)
          : json({ global: {} });
      // A filter id the SDK remembered from an earlier test reads back as a different filter.
      if (url.pathname.includes('/filter'))
        return json(init?.method === 'POST' ? { filter_id: 'f1' } : {});
      if (url.pathname.endsWith('/sync')) {
        syncs.push(url.searchParams);
        if (syncs.length === 1 && !url.searchParams.has('since'))
          return json({ next_batch: 's1' });
        return new Promise((resolve, reject) => {
          pending.push((body) => resolve(json(body)));
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        });
      }
      return json({ errcode: 'M_UNRECOGNIZED' }, 404);
    };
    const client = createClient({
      baseUrl: 'https://hs.example',
      userId: '@me:hs',
      accessToken: 'tok',
      fetchFn,
    });
    const states: SyncState[] = [];
    client.on(ClientEvent.Sync, (state) => states.push(state));
    /** Answer the latest waiting `/sync`. */
    const respond = (body: unknown) => pending.at(-1)?.(body);
    return { client, syncs, states, respond, server };
  }

  async function syncingClient() {
    const server = fakeServerClient();
    await server.client.startClient({ initialSyncLimit: 1 });
    await vi.waitFor(() => expect(server.syncs).toHaveLength(2));
    return server;
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it('resumes from the token it stopped at with a catch-up sync, never reporting itself stopped', async () => {
    const { client, syncs, states } = await syncingClient();
    try {
      pauseClientSync(client);
      await settle();

      resumeClientSync(client);

      await vi.waitFor(() => expect(syncs).toHaveLength(3));
      expect(syncs[2].get('since')).toBe('s1');
      expect(syncs[2].get('timeout')).toBe('0');
      await settle();
      expect(states).toEqual([SyncState.Prepared, SyncState.Syncing]);
      // Still connecting, so a conversation waiting for its room keeps waiting.
      expect(client.getSyncState()).toBe(SyncState.Catchup);
    } finally {
      client.stopClient();
    }
  });

  it('starts no second loop when the client is already syncing', async () => {
    const { client, syncs } = await syncingClient();
    try {
      resumeClientSync(client);
      await settle();

      expect(syncs).toHaveLength(2);
    } finally {
      client.stopClient();
    }
  });

  it('ends rapid switches with one loop and no late stop from the old one', async () => {
    const { client, syncs, states } = await syncingClient();
    try {
      pauseClientSync(client);
      resumeClientSync(client);
      pauseClientSync(client);
      resumeClientSync(client);

      await vi.waitFor(() => expect(syncs.length).toBeGreaterThan(2));
      await settle();
      expect(syncs).toHaveLength(3);
      expect(syncs[2].get('timeout')).toBe('0');
      expect(states).not.toContain(SyncState.Stopped);
      expect(client.getSyncState()).toBe(SyncState.Catchup);
    } finally {
      client.stopClient();
    }
  });

  it('waits for the old loop to finish the response it is processing', async () => {
    const { client, syncs, respond } = await syncingClient();
    let saved!: () => void;
    vi.spyOn(client.store, 'setSyncData').mockImplementationOnce(
      () => new Promise<void>((resolve) => (saved = resolve)),
    );
    try {
      respond({ next_batch: 's2' });
      await vi.waitFor(() => expect(saved).toBeDefined());

      pauseClientSync(client);
      resumeClientSync(client);
      await settle();
      expect(syncs).toHaveLength(2);

      saved();
      await vi.waitFor(() => expect(syncs).toHaveLength(3));
      expect(syncs[2].get('since')).toBe('s2');
    } finally {
      client.stopClient();
    }
  });

  it('reports a paused client as catching up, not as still syncing', async () => {
    const { client } = await syncingClient();
    try {
      pauseClientSync(client);

      expect(client.getSyncState()).toBe(SyncState.Catchup);
    } finally {
      client.stopClient();
    }
  });

  it('still resumes when the old loop dies on a store write instead of stopping', async () => {
    const { client, syncs, respond } = await syncingClient();
    let failWrite!: (error: Error) => void;
    vi.spyOn(client.store, 'setSyncData').mockImplementationOnce(
      () => new Promise<void>((_, reject) => (failWrite = reject)),
    );
    try {
      respond({ next_batch: 's2' });
      await vi.waitFor(() => expect(failWrite).toBeDefined());
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      pauseClientSync(client);
      resumeClientSync(client);
      failWrite(new Error('Connection to Indexed Database server lost'));
      await vi.advanceTimersByTimeAsync(PAUSED_LOOP_EXIT_TIMEOUT_MS);
      vi.useRealTimers();

      await vi.waitFor(() => expect(syncs).toHaveLength(3));
      expect(syncs[2].get('since')).toBe('s2');
    } finally {
      vi.useRealTimers();
      client.stopClient();
    }
  });

  it('says nothing when a resumed loop is paused during its keep-alive', async () => {
    const { client, server } = await syncingClient();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      pauseClientSync(client);
      server.pushRulesFail = true;
      server.versionsHang = true;
      resumeClientSync(client);
      // The push rules fail, so the resumed loop polls /versions until the server answers.
      await vi.advanceTimersByTimeAsync(8_000);

      pauseClientSync(client);
      await vi.advanceTimersByTimeAsync(11_000);

      expect(warn).not.toHaveBeenCalledWith(
        "Couldn't resume syncing.",
        expect.anything(),
      );
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
      client.stopClient();
    }
  });

  it('resumes a loop paused during startup only after its saved sync is replayed', async () => {
    const { client, syncs } = fakeServerClient();
    let replay!: (saved: unknown) => void;
    vi.spyOn(client.store, 'getSavedSyncToken').mockResolvedValue('s0');
    vi.spyOn(client.store, 'getSavedSync').mockReturnValue(
      new Promise((resolve) => (replay = resolve)) as never,
    );
    try {
      await client.startClient({ initialSyncLimit: 1 });
      pauseClientSync(client);
      resumeClientSync(client);
      await settle();

      replay({ nextBatch: 's0', roomsData: {}, accountData: [] });

      await vi.waitFor(() =>
        expect(syncs.some((query) => query.get('timeout') === '0')).toBe(true),
      );
      await settle();
      expect(syncs.map((query) => query.get('since'))).not.toContain(null);
    } finally {
      client.stopClient();
    }
  });

  it('leaves a stopped client stopped', async () => {
    const { client, syncs } = await syncingClient();
    client.stopClient();

    resumeClientSync(client);
    await settle();

    expect(syncs).toHaveLength(2);
  });
});

describe('keepEchoesOverResets', () => {
  const ROOM = '!r:hs';

  function setup() {
    const sdk = createClient({ baseUrl: 'https://hs', userId: '@me:hs' });
    const target = new Room(ROOM, sdk, '@me:hs');
    // As sync wires a room it creates.
    sdk.reEmitter.reEmit(target, [RoomEvent.TimelineReset]);
    const echo = (txnId: string, status = EventStatus.NOT_SENT) => {
      const event = new MatrixEvent({
        event_id: `~${ROOM}:${txnId}`,
        room_id: ROOM,
        type: 'm.room.message',
        sender: '@me:hs',
        origin_server_ts: 1,
        content: { msgtype: 'm.text', body: txnId },
      });
      event.setTxnId(txnId);
      event.setStatus(EventStatus.SENDING);
      target.addPendingEvent(event, txnId);
      event.setStatus(status);
      return event;
    };
    const remote = (id: string, txnId?: string) =>
      new MatrixEvent({
        event_id: id,
        room_id: ROOM,
        type: 'm.room.message',
        sender: '@me:hs',
        origin_server_ts: 2,
        content: { msgtype: 'm.text', body: id },
        unsigned: txnId ? { transaction_id: txnId } : {},
      });
    const shown = () => target.getLiveTimeline().getEvents();
    return { sdk, target, echo, remote, shown };
  }

  it('puts messages the server does not have back after a gappy sync', async () => {
    const { sdk, target, echo, remote, shown } = setup();
    keepEchoesOverResets(sdk);
    const failed = echo('failed');
    const sending = echo('sending', EventStatus.SENDING);
    echo('sent', EventStatus.SENT);
    echo('cancelled', EventStatus.CANCELLED);

    target.resetLiveTimeline('gap', undefined);
    await Promise.resolve();
    await target.addLiveEvents([remote('$new')], { addToState: false });

    expect(shown().map((event) => event.getId())).toEqual([
      failed.getId(),
      sending.getId(),
      '$new',
    ]);
  });

  it('shows a message once when the sync that left the gap brings it', async () => {
    const { sdk, target, echo, remote, shown } = setup();
    keepEchoesOverResets(sdk);
    echo('stalled');

    target.resetLiveTimeline('gap', undefined);
    await target.addLiveEvents([remote('$sent', 'stalled')], {
      addToState: false,
    });
    await Promise.resolve();

    expect(shown().map((event) => event.getId())).toEqual(['$sent']);
  });

  it('adds nothing twice when the reset itself keeps the echoes', async () => {
    const { sdk, target, echo, shown } = setup();
    keepEchoesOverResets(sdk);
    const failed = echo('failed');
    const set = target.getUnfilteredTimelineSet();

    set.resetLiveTimeline('cut');
    set.addEventToTimeline(failed, set.getLiveTimeline(), {
      toStartOfTimeline: false,
      addToState: false,
    });
    await Promise.resolve();

    expect(shown()).toEqual([failed]);
  });

  it('stops with the call it returns', async () => {
    const { sdk, target, echo, shown } = setup();
    keepEchoesOverResets(sdk)();
    echo('failed');

    target.resetLiveTimeline('gap', undefined);
    await Promise.resolve();

    expect(shown()).toEqual([]);
  });
});
