import { Direction, HTTPError, Method, type MatrixClient } from 'matrix-js-sdk';
import { describe, expect, it, vi } from 'vitest';
import { fetchContextEvents, fetchHistoryEvents } from './history-pages';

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
