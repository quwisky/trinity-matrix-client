import {
  Direction,
  HTTPError,
  MatrixError,
  MatrixEvent,
  Method,
  type Filter,
  type IRoomEvent,
  type IStateEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchContextEvents,
  fetchHistoryEvents,
  readHistoryPage,
} from './history-pages';
import {
  ALICE,
  ROOM,
  edit,
  encrypted,
  historyServer,
  loadIntoRoom,
  lock,
  page,
  text,
  type HistoryServer,
} from './history.spec-harness';
import { UNENCRYPTED_SHIELD } from './shields';

function fakeClient(over: {
  messages?: { chunk: { id: string }[]; end?: string };
  request?: () => Promise<unknown>;
}) {
  const mapper = vi.fn((raw: { id: string }) => ({ id: raw.id }));
  const addEventsToTimeline = vi.fn();
  const client = {
    getRoom: () => ({ addEventsToTimeline }),
    getEventMapper: vi.fn(() => mapper),
    createMessagesRequest: vi.fn(async () => over.messages),
    decryptEventIfNeeded: vi.fn(async (): Promise<void> => undefined),
    http: { authedRequest: vi.fn(over.request ?? (async () => ({}))) },
  };
  return { client, addEventsToTimeline };
}

const asClient = (c: unknown) => c as MatrixClient;

describe('fetchHistoryEvents', () => {
  it('maps quietly, decrypts every event and never touches the room', async () => {
    const { client, addEventsToTimeline } = fakeClient({
      messages: { chunk: [{ id: 'a' }, { id: 'b' }], end: 't2' },
    });
    const page = await fetchHistoryEvents(
      asClient(client),
      '!r:hs',
      't1',
      Direction.Backward,
    );
    expect(client.getEventMapper).toHaveBeenCalledWith({ preventReEmit: true });
    expect(client.getEventMapper).not.toHaveBeenCalledWith();
    expect(client.createMessagesRequest).toHaveBeenCalledWith(
      '!r:hs',
      't1',
      100,
      Direction.Backward,
    );
    expect(client.decryptEventIfNeeded).toHaveBeenCalledTimes(2);
    expect(page.events).toHaveLength(2);
    expect(page.nextToken).toBe('t2');
    expect(addEventsToTimeline).not.toHaveBeenCalled();
  });

  it('does not resolve until every decryption has finished', async () => {
    const { client } = fakeClient({
      messages: { chunk: [{ id: 'a' }, { id: 'b' }], end: 't2' },
    });
    let finishDecrypting!: () => void;
    const slow = new Promise<void>((resolve) => (finishDecrypting = resolve));
    client.decryptEventIfNeeded.mockReturnValue(slow);
    let resolved = false;
    const pending = fetchHistoryEvents(
      asClient(client),
      '!r',
      't1',
      Direction.Backward,
    ).then((page) => {
      resolved = true;
      return page;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resolved).toBe(false);
    finishDecrypting();
    expect((await pending).events).toHaveLength(2);
  });

  it('keeps events whose decryption rejects', async () => {
    const { client } = fakeClient({
      messages: { chunk: [{ id: 'a' }], end: 't2' },
    });
    client.decryptEventIfNeeded.mockRejectedValue(new Error('no keys'));
    const page = await fetchHistoryEvents(
      asClient(client),
      '!r',
      't1',
      Direction.Backward,
    );
    expect(page.events).toHaveLength(1);
  });

  it('ends on an empty chunk or an unchanged token', async () => {
    const empty = fakeClient({ messages: { chunk: [], end: 't2' } });
    expect(
      (
        await fetchHistoryEvents(
          asClient(empty.client),
          '!r',
          't1',
          Direction.Backward,
        )
      ).nextToken,
    ).toBeNull();
    const same = fakeClient({ messages: { chunk: [{ id: 'a' }], end: 't1' } });
    expect(
      (
        await fetchHistoryEvents(
          asClient(same.client),
          '!r',
          't1',
          Direction.Backward,
        )
      ).nextToken,
    ).toBeNull();
  });

  it('reads on past an empty chunk when the server filtered it', async () => {
    const read = (messages: { chunk: { id: string }[]; end?: string }) =>
      fetchHistoryEvents(
        asClient(fakeClient({ messages }).client),
        '!r',
        't1',
        Direction.Backward,
        undefined,
        {} as Filter,
      );
    expect((await read({ chunk: [], end: 't2' })).nextToken).toBe('t2');
    expect((await read({ chunk: [], end: 't1' })).nextToken).toBeNull();
    expect((await read({ chunk: [] })).nextToken).toBeNull();
  });

  it('keeps the token of a short chunk', async () => {
    const { client } = fakeClient({
      messages: { chunk: [{ id: 'a' }], end: 't2' },
    });
    const page = await fetchHistoryEvents(
      asClient(client),
      '!r',
      't1',
      Direction.Forward,
      100,
    );
    expect(page.nextToken).toBe('t2');
  });
});

describe('fetchContextEvents', () => {
  it('requests /context with limit 40 and orders both sides oldest first', async () => {
    const { client, addEventsToTimeline } = fakeClient({
      request: async () => ({
        event: { id: 'T' },
        events_before: [{ id: 'b2' }, { id: 'b1' }],
        events_after: [{ id: 'a1' }, { id: 'a2' }],
        start: 's',
        end: 'e',
      }),
    });
    const result = await fetchContextEvents(asClient(client), '!r:hs', '$e');
    expect(client.http.authedRequest).toHaveBeenCalledWith(
      Method.Get,
      '/rooms/!r%3Ahs/context/%24e',
      { limit: 40 },
    );
    expect(result).toMatchObject({
      target: { id: 'T' },
      before: [{ id: 'b1' }, { id: 'b2' }],
      after: [{ id: 'a1' }, { id: 'a2' }],
      startToken: 's',
      endToken: 'e',
    });
    expect(addEventsToTimeline).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'not-found'],
    [403, 'forbidden'],
    [500, 'failed'],
  ])('maps HTTP %i to %s', async (status, expected) => {
    const { client } = fakeClient({
      request: async () => {
        throw new HTTPError('x', status);
      },
    });
    expect(await fetchContextEvents(asClient(client), '!r', '$e')).toBe(
      expected,
    );
  });

  it('maps a suspended account to suspended, not forbidden', async () => {
    const { client } = fakeClient({
      request: async () => {
        throw new MatrixError({ errcode: 'M_USER_SUSPENDED' }, 403);
      },
    });
    expect(await fetchContextEvents(asClient(client), '!r', '$e')).toBe(
      'suspended',
    );
  });

  it('maps a non-HTTP rejection to failed', async () => {
    const { client } = fakeClient({
      request: async () => {
        throw new Error('offline');
      },
    });
    expect(await fetchContextEvents(asClient(client), '!r', '$e')).toBe(
      'failed',
    );
  });
});

describe('readHistoryPage', () => {
  afterEach(() => vi.restoreAllMocks());

  const read = (s: HistoryServer) => readHistoryPage(s.client, s.room, 't0');

  it('turns a message into a record and keeps the next token', async () => {
    const s = historyServer();
    s.pages.set('b:t0', page([encrypted('$m', 5)], 't1'));

    const result = await read(s);

    expect(result.records).toEqual([
      {
        eventId: '$m',
        sender: ALICE,
        ts: 5,
        body: 'secret $m',
        shield: null,
        threadRootId: null,
      },
    ]);
    expect(result.nextToken).toBe('t1');
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it('looks up what came before encryption once for the page', async () => {
    const s = historyServer();
    s.pages.set('b:t0', page([text('$m2', 20), text('$m1', 10)]));
    const timeline = vi.spyOn(s.room, 'getLiveTimeline');

    const { records } = await read(s);

    expect(records.map(({ shield }) => shield)).toEqual([
      UNENCRYPTED_SHIELD,
      UNENCRYPTED_SHIELD,
    ]);
    expect(timeline).toHaveBeenCalledOnce();
  });

  it('gives no record for a redacted, non-message or state event', async () => {
    const s = historyServer();
    const topic: IStateEvent = {
      ...text('$topic', 2),
      type: 'm.room.topic',
      state_key: '',
      content: { topic: 'hi' },
    };
    s.clear.set('$reaction', {
      type: 'm.reaction',
      content: {
        'm.relates_to': { rel_type: 'm.annotation', event_id: '$x', key: 'y' },
      },
    });
    s.pages.set(
      'b:t0',
      page(
        [
          {
            ...text('$gone', 4),
            content: {},
            unsigned: {
              redacted_because: {
                type: 'm.room.redaction',
                event_id: '$red',
                sender: ALICE,
                origin_server_ts: 6,
                content: {},
              },
            },
          } as IRoomEvent,
          encrypted('$reaction', 3),
          topic,
        ],
        't1',
      ),
    );

    const result = await read(s);

    expect(result.records).toEqual([]);
    expect(result.pending).toEqual([]);
  });

  it('records a page event the room also holds, once', async () => {
    const s = historyServer();
    await loadIntoRoom(s, [text('$loaded', 5)]);
    s.pages.set('b:t0', page([text('$loaded', 5), text('$old', 4)], 't1'));

    const result = await read(s);

    expect(result.records.map((r) => r.eventId)).toEqual(['$loaded', '$old']);
  });

  it('holds an undecryptable event as pending instead of a record', async () => {
    const s = historyServer();
    lock(s, '$locked');
    lock(s, '$reaction');
    s.pages.set(
      'b:t0',
      page(
        [
          encrypted('$locked', 5),
          encrypted('$reaction', 4, {
            'm.relates_to': {
              rel_type: 'm.annotation',
              event_id: '$locked',
              key: 'y',
            },
          }),
        ],
        't1',
      ),
    );

    const result = await read(s);

    expect(result.records).toEqual([]);
    expect(result.pending.map((e) => e.getId())).toEqual(['$locked']);
  });

  it('collects edits apart from records', async () => {
    const s = historyServer();
    const older = edit('$e1', 10, '$orig', 'first');
    const newer = edit('$e2', 20, '$orig', 'second');
    s.clear.set('$e1', older.clear).set('$e2', newer.clear);
    s.pages.set('b:t0', page([older.wire, newer.wire], 't1'));

    const result = await read(s);

    expect(result.records).toEqual([]);
    expect(result.edits.map((e) => e.getId())).toEqual(['$e1', '$e2']);
  });

  it('reads the body of a bundled encrypted edit once it has decrypted', async () => {
    const s = historyServer();
    const bundled = edit('$e', 9, '$orig', 'edited');
    s.clear.set('$e', bundled.clear);
    s.slow.add('$e');
    s.pages.set(
      'b:t0',
      page(
        [
          {
            ...encrypted('$orig', 5),
            unsigned: { 'm.relations': { 'm.replace': bundled.wire } },
          } as IRoomEvent,
        ],
        't1',
      ),
    );

    const result = await read(s);

    expect(result.records.map((r) => r.body)).toEqual(['edited']);
  });

  it('names the thread of a thread reply', async () => {
    const s = historyServer();
    // Thread support is a start option, and this client never starts.
    vi.spyOn(s.client, 'supportsThreads').mockReturnValue(true);
    s.pages.set(
      'b:t0',
      page(
        [
          encrypted('$reply', 5, {
            'm.relates_to': { rel_type: 'm.thread', event_id: '$root' },
          }),
        ],
        't1',
      ),
    );

    const [record] = (await read(s)).records;

    expect(record.threadRootId).toBe('$root');
  });

  it('marks a message sent in the clear into an encrypted room', async () => {
    const s = historyServer();
    s.room.currentState.setStateEvents([
      new MatrixEvent({
        event_id: '$enc',
        room_id: ROOM,
        type: 'm.room.encryption',
        state_key: '',
        sender: ALICE,
        origin_server_ts: 1,
        content: { algorithm: 'm.megolm.v1.aes-sha2' },
      }),
    ]);
    s.pages.set(
      'b:t0',
      page([text('$plain', 5), encrypted('$sealed', 4)], 't1'),
    );

    const shields = (await read(s)).records.map((r) => r.shield);

    expect(shields).toEqual([UNENCRYPTED_SHIELD, null]);
  });
});
