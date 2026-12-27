import { fakeIndexedDb } from '@trinity/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IndexedDbMentionStore,
  MENTION_IDB_CONNECT_TIMEOUT_MS,
} from './indexed-db-mention-store';
import { MENTION_MAX_AGE_MS } from './mention-index-store';

const NOW = 2_000_000_000_000;

function mention(eventId: string, ts: number, roomId = '!r') {
  return { eventId, roomId, ts };
}

function setup() {
  const idb = fakeIndexedDb();
  vi.stubGlobal('IDBKeyRange', idb.keyRange);
  return { idb, store: new IndexedDbMentionStore(idb.factory) };
}

/** A factory whose open request the test settles by hand, or never. */
function pendingFactory() {
  const request: Record<string, unknown> = {};
  return {
    request,
    factory: { open: () => request } as unknown as IDBFactory,
    fire: (event: 'onsuccess' | 'onblocked') =>
      (request[event] as (() => void) | undefined)?.(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('IndexedDbMentionStore rows', () => {
  let store: IndexedDbMentionStore;

  beforeEach(() => {
    ({ store } = setup());
  });

  it('pages newest first and continues strictly before the cursor', async () => {
    await store.put('a', mention('$old', NOW - 30), NOW);
    await store.put('a', mention('$tieA', NOW - 20), NOW);
    await store.put('a', mention('$tieB', NOW - 20), NOW);
    await store.put('a', mention('$new', NOW - 10), NOW);

    const first = await store.page('a', null, 2, NOW);
    expect(first).toEqual([
      mention('$new', NOW - 10),
      mention('$tieB', NOW - 20),
    ]);
    const rest = await store.page('a', first[1], 10, NOW);
    expect(rest.map((row) => row.eventId)).toEqual(['$tieA', '$old']);
  });

  it('keeps one row per event', async () => {
    await store.put('a', mention('$1', NOW - 10, '!first'), NOW);
    await store.put('a', mention('$1', NOW - 5, '!second'), NOW);

    expect(await store.page('a', null, 10, NOW)).toEqual([
      mention('$1', NOW - 5, '!second'),
    ]);
  });

  it('moves rows dated in the future to now with the next mention, losing none', async () => {
    const later = NOW + 5 * MENTION_MAX_AGE_MS;
    await store.put('a', mention('$ahead', later), later);
    await store.put('b', mention('$other', later), later);

    await store.put('a', mention('$first', NOW - 5), NOW);
    await store.put('a', mention('$second', NOW + 10), NOW + 10);

    const rows = await store.page('a', null, 10, NOW + 10);
    expect(rows.map(({ eventId, ts }) => [eventId, ts])).toEqual([
      ['$second', NOW + 10],
      ['$ahead', NOW],
      ['$first', NOW - 5],
    ]);
    expect(await store.count('b')).toBe(1);
  });

  it.each([
    ['an hour', 60 * 60 * 1000],
    ['days', 5 * 24 * 60 * 60 * 1000],
  ])(
    'keeps the dates of its rows while the device clock is %s behind',
    async (_name, behind) => {
      await store.put('a', mention('$older', NOW - 20), NOW - 20);
      await store.put('a', mention('$newer', NOW - 10), NOW - 10);

      // Sent just now, so dated after this clock: the recorder stores the clock's time.
      const clock = NOW - behind;
      await store.put('a', mention('$arrived', clock), clock);

      expect(await store.page('a', null, 10, NOW)).toEqual([
        mention('$newer', NOW - 10),
        mention('$older', NOW - 20),
        mention('$arrived', clock),
      ]);
    },
  );

  it('keeps each account’s rows apart', async () => {
    await store.put('a', mention('$1', NOW - 2), NOW);
    await store.put('a', mention('$2', NOW - 1), NOW);
    await store.put('b', mention('$1', NOW - 1), NOW);

    expect(await store.count('a')).toBe(2);
    expect(await store.count('b')).toBe(1);
    expect(await store.count()).toBe(3);
    expect(await store.page('b', null, 10, NOW)).toEqual([
      mention('$1', NOW - 1),
    ]);

    await store.remove('a', ['$1']);
    expect(await store.count('a')).toBe(1);
    expect(await store.count('b')).toBe(1);

    await store.clearAccount('a');
    expect(await store.count('a')).toBe(0);
    expect(await store.count('b')).toBe(1);
  });

  it('drops the rows of every account that is no longer kept', async () => {
    await store.put('a', mention('$1', NOW), NOW);
    await store.put('b', mention('$2', NOW), NOW);
    await store.put('c', mention('$3', NOW), NOW);

    await store.keepOnlyAccounts(['b']);

    expect(await store.count()).toBe(1);
    expect(await store.count('b')).toBe(1);
  });

  it('deletes rows past the age limit on the next put, for that account only', async () => {
    const longAgo = NOW - MENTION_MAX_AGE_MS - 1;
    await store.put('a', mention('$expired', longAgo), longAgo);
    await store.put('b', mention('$expired', longAgo), longAgo);

    await store.put('a', mention('$fresh', NOW), NOW);

    expect(await store.count('a')).toBe(1);
    expect(await store.count('b')).toBe(1);
  });

  it('never pages a row past the age limit, even before a put deletes it', async () => {
    const edge = NOW - MENTION_MAX_AGE_MS;
    await store.put('a', mention('$expired', edge - 1), edge - 1);
    await store.put('a', mention('$edge', edge), edge);

    expect(await store.page('a', null, 10, NOW)).toEqual([
      mention('$edge', edge),
    ]);
    expect(
      await store.page('a', { ts: edge - 1, eventId: '$x' }, 10, NOW),
    ).toEqual([]);
  });
});

describe('IndexedDbMentionStore failures', () => {
  it('rejects a put with the storage error and keeps nothing of it', async () => {
    const { idb, store } = setup();
    await store.put('a', mention('$kept', NOW - 1), NOW);
    const quota = new DOMException('Disk full', 'QuotaExceededError');
    idb.failNext('put', quota);

    await expect(store.put('a', mention('$lost', NOW), NOW)).rejects.toBe(
      quota,
    );

    expect(
      (await store.page('a', null, 10, NOW)).map((r) => r.eventId),
    ).toEqual(['$kept']);
  });

  it('rejects a read whose request fails', async () => {
    const { idb, store } = setup();
    await store.put('a', mention('$1', NOW), NOW);
    const failure = new DOMException('Corrupt', 'UnknownError');

    idb.failNext('count', failure);
    await expect(store.count('a')).rejects.toBe(failure);
    idb.failNext('openCursor', failure);
    await expect(store.page('a', null, 10, NOW)).rejects.toBe(failure);
    idb.failNext('openCursor', failure);
    await expect(store.keepOnlyAccounts([])).rejects.toBe(failure);
    idb.failNext('delete', failure);
    await expect(store.remove('a', ['$1'])).rejects.toBe(failure);
    idb.failNext('delete', failure);
    await expect(store.clearAccount('a')).rejects.toBe(failure);

    expect(await store.count('a')).toBe(1);
  });

  it('removes nothing, and opens nothing, for an empty list', async () => {
    const open = vi.fn();
    const store = new IndexedDbMentionStore({ open } as unknown as IDBFactory);

    await expect(store.remove('a', [])).resolves.toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects when the open throws', async () => {
    const refused = new DOMException('Denied', 'SecurityError');
    const store = new IndexedDbMentionStore({
      open: () => {
        throw refused;
      },
    } as unknown as IDBFactory);

    await expect(store.count()).rejects.toBe(refused);
  });

  it('rejects when another connection blocks the open', async () => {
    const { factory, fire } = pendingFactory();
    const counted = new IndexedDbMentionStore(factory).count();
    fire('onblocked');

    await expect(counted).rejects.toThrow('IndexedDB open blocked');
  });

  it('gives up on an open that does not answer, and closes it if it answers later', async () => {
    vi.useFakeTimers();
    const { factory, request, fire } = pendingFactory();
    const counted = new IndexedDbMentionStore(factory).count();
    const outcome = expect(counted).rejects.toThrow('IndexedDB open timed out');

    await vi.advanceTimersByTimeAsync(MENTION_IDB_CONNECT_TIMEOUT_MS);
    await outcome;

    const close = vi.fn();
    request['result'] = { close };
    fire('onsuccess');
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('IndexedDbMentionStore wipe', () => {
  it('deletes the database', async () => {
    const { idb, store } = setup();
    await store.put('@a:hs', mention('$1', NOW), NOW);

    await store.deleteAll();

    expect(idb.names()).toEqual([]);
  });

  it('gives way to a wipe that starts while one of its operations is open', async () => {
    const { idb, store } = setup();
    await store.put('@a:hs', mention('$1', NOW), NOW);

    const reading = store.count('@a:hs');
    await store.deleteAll();
    await reading.catch(() => undefined);

    expect(idb.names()).toEqual([]);
  });

  it('reports a wipe that another connection blocks', async () => {
    const { idb, store } = setup();
    await store.put('@a:hs', mention('$1', NOW), NOW);
    await new Promise((opened) => {
      idb.factory.open(idb.names()[0]).onsuccess = opened;
    });

    await expect(store.deleteAll()).rejects.toThrow('blocked');
  });
});
