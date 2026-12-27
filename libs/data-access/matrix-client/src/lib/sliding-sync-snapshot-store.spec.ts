import { describe, expect, it } from 'vitest';
import type { IMinimalEvent } from 'matrix-js-sdk';
import {
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotDelta,
  type SnapshotMeta,
  type SnapshotRoom,
} from './sliding-sync-snapshot';
import {
  mergeDeltas,
  SlidingSyncSnapshotStore,
  type SyncStartRecord,
} from './sliding-sync-snapshot-store';

const meta = (pos: string): SnapshotMeta => ({
  version: SNAPSHOT_SCHEMA_VERSION,
  homeserver: 'https://hs',
  pos,
  rangeEnd: 9,
  toDeviceSince: null,
  supportsSlidingSync: true,
  confirmedAt: 1,
});

const room = (roomId: string, name = roomId): SnapshotRoom => ({
  roomId,
  fields: { name },
  requiredState: [],
  chunks: [],
  accountData: {},
});

const accountData = (type: string, value: string): IMinimalEvent => ({
  type,
  content: { value },
});

const delta = (
  pos: string,
  over: Partial<SnapshotDelta> = {},
): SnapshotDelta => ({
  meta: meta(pos),
  rooms: [],
  removedRoomIds: [],
  globalAccountData: [],
  ...over,
});

const start = (startedAt: number): SyncStartRecord => ({
  startedAt,
  mode: 'sliding-fresh',
  fromSnapshot: false,
  msToFirstRooms: 10,
  msToFirstServerResponse: 20,
});

describe('mergeDeltas', () => {
  it('the newer meta and room win', () => {
    const merged = mergeDeltas(
      delta('1', { rooms: [room('!a', 'old'), room('!b')] }),
      delta('2', { rooms: [room('!a', 'new')] }),
    );

    expect(merged.meta.pos).toBe('2');
    expect(merged.rooms.map((r) => [r.roomId, r.fields.name])).toEqual([
      ['!a', 'new'],
      ['!b', '!b'],
    ]);
  });

  it('a room removed then re-sent is kept', () => {
    const merged = mergeDeltas(
      delta('1', { removedRoomIds: ['!a'] }),
      delta('2', { rooms: [room('!a')] }),
    );

    expect(merged.removedRoomIds).toEqual([]);
    expect(merged.rooms.map((r) => r.roomId)).toEqual(['!a']);
  });

  it('a room sent then removed is removed', () => {
    const merged = mergeDeltas(
      delta('1', { rooms: [room('!a')] }),
      delta('2', { removedRoomIds: ['!a'] }),
    );

    expect(merged.removedRoomIds).toEqual(['!a']);
    expect(merged.rooms).toEqual([]);
  });

  it('global account data merges by type', () => {
    const merged = mergeDeltas(
      delta('1', {
        globalAccountData: [accountData('m.a', '1'), accountData('m.b', '1')],
      }),
      delta('2', { globalAccountData: [accountData('m.a', '2')] }),
    );

    expect(
      merged.globalAccountData.map((e) => [e.type, e.content['value']]),
    ).toEqual([
      ['m.a', '2'],
      ['m.b', '1'],
    ]);
  });
});

interface FakeTx {
  readonly stores: readonly string[];
  readonly mode: string;
  readonly puts: { store: string; value: unknown; key?: unknown }[];
  readonly deletes: { store: string; key: unknown }[];
  finish(): void;
  abort(): void;
}

/** A minimal in-memory IDBFactory; with `hold`, transactions complete only on `finish()`. */
function fakeIdb(options: { failOpens?: number; hold?: boolean } = {}) {
  const databases = new Map<string, Map<string, Map<unknown, unknown>>>();
  const keyPaths = new Map<string, string | undefined>();
  const transactions: FakeTx[] = [];
  const deleted: string[] = [];
  let failOpens = options.failOpens ?? 0;

  const request = <T>(run: () => T) => {
    const req: Record<string, unknown> = {};
    queueMicrotask(() => {
      try {
        req['result'] = run();
        (req['onsuccess'] as (() => void) | undefined)?.();
      } catch (error) {
        req['error'] = error;
        (req['onerror'] as (() => void) | undefined)?.();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const factory = {
    open(name: string) {
      const req = {} as Record<string, unknown>;
      queueMicrotask(() => {
        if (failOpens > 0) {
          failOpens--;
          req['error'] = new Error('open failed');
          (req['onerror'] as () => void)();
          return;
        }
        let db = databases.get(name);
        if (!db) {
          db = new Map();
          databases.set(name, db);
          req['result'] = dbApi(db);
          (req['onupgradeneeded'] as () => void)();
        }
        req['result'] = dbApi(db);
        (req['onsuccess'] as () => void)();
      });
      return req as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string) {
      deleted.push(name);
      databases.delete(name);
      return request(() => undefined) as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  const dbApi = (db: Map<string, Map<unknown, unknown>>) => ({
    createObjectStore(store: string, opts?: { keyPath?: string }) {
      db.set(store, new Map());
      keyPaths.set(store, opts?.keyPath);
    },
    close() {},
    transaction(stores: string | string[], mode: string) {
      const tx = {
        stores: [stores].flat(),
        mode,
        puts: [],
        deletes: [],
      } as unknown as FakeTx & Record<string, unknown>;
      const done = () => (tx['oncomplete'] as (() => void) | undefined)?.();
      tx.finish = done;
      tx.abort = () => (tx['onabort'] as (() => void) | undefined)?.();
      transactions.push(tx);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const touch = () => {
        if (options.hold) return;
        clearTimeout(timer);
        timer = setTimeout(done, 0);
      };
      touch();
      (tx as Record<string, unknown>)['objectStore'] = (store: string) => {
        const data = db.get(store)!;
        const keyOf = (value: unknown, key?: unknown) =>
          keyPaths.get(store)
            ? (value as Record<string, unknown>)[keyPaths.get(store)!]
            : key;
        return {
          put: (value: unknown, key?: unknown) => {
            touch();
            tx.puts.push({ store, value, key });
            data.set(keyOf(value, key), value);
            return request(() => undefined);
          },
          delete: (key: unknown) => {
            touch();
            tx.deletes.push({ store, key });
            data.delete(key);
            return request(() => undefined);
          },
          clear: () => {
            touch();
            data.clear();
            return request(() => undefined);
          },
          get: (key: unknown) => {
            touch();
            return request(() => data.get(key));
          },
          getAll: () => {
            touch();
            return request(() => [...data.values()]);
          },
          getAllKeys: () => {
            touch();
            return request(() => [...data.keys()]);
          },
        };
      };
      return tx;
    },
  });

  return { factory, transactions, deleted, databases };
}

const writes = (tx: FakeTx) => tx.mode === 'readwrite';
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('SlidingSyncSnapshotStore', () => {
  it('reads back what was written', async () => {
    const { factory } = fakeIdb();
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    store.write(
      delta('1', {
        rooms: [room('!a')],
        globalAccountData: [accountData('m.a', '1')],
      }),
    );
    store.putStart(start(1));
    await store.flush();
    const snapshot = await store.read();

    expect(snapshot.meta?.pos).toBe('1');
    expect(snapshot.rooms.map((r) => r.roomId)).toEqual(['!a']);
    expect(snapshot.globalAccountData.map((e) => e.type)).toEqual(['m.a']);
    expect(snapshot.starts.map((s) => s.startedAt)).toEqual([1]);
  });

  it('writes meta, rooms and account data in one transaction', async () => {
    const { factory, transactions } = fakeIdb();
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    store.write(
      delta('1', {
        rooms: [room('!a')],
        removedRoomIds: ['!b'],
        globalAccountData: [accountData('m.a', '1')],
      }),
    );
    await store.flush();

    const tx = transactions.filter(writes);
    expect(tx).toHaveLength(1);
    expect([...tx[0].stores].sort()).toEqual(['accountData', 'meta', 'rooms']);
    expect(tx[0].deletes).toEqual([{ store: 'rooms', key: '!b' }]);
  });

  it('a write queued behind a running write merges into one transaction carrying the newest pos', async () => {
    const { factory, transactions } = fakeIdb({ hold: true });
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    store.write(delta('1', { rooms: [room('!a')] }));
    await tick();
    store.write(delta('2', { rooms: [room('!b')] }));
    store.write(delta('3', { rooms: [room('!c')] }));
    await tick();
    expect(transactions.filter(writes)).toHaveLength(1);

    transactions.filter(writes)[0].finish();
    await tick();
    const queued = transactions.filter(writes)[1];
    queued.finish();
    await store.flush();

    expect(transactions.filter(writes)).toHaveLength(2);
    expect(
      queued.puts.find((p) => p.store === 'meta')?.value as SnapshotMeta,
    ).toMatchObject({ pos: '3' });
    expect(
      queued.puts
        .filter((p) => p.store === 'rooms')
        .map((p) => p.key ?? p.value),
    ).toHaveLength(2);
  });

  it('a failed write is carried into the next one', async () => {
    const { factory, transactions } = fakeIdb({ hold: true });
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    store.write(delta('1', { rooms: [room('!a')] }));
    await tick();
    transactions.filter(writes)[0].abort();
    await tick();
    store.write(delta('2', { rooms: [room('!b')] }));
    await tick();
    const next = transactions.filter(writes)[1];
    next.finish();
    await store.flush();

    expect(
      next.puts.find((p) => p.store === 'meta')?.value as SnapshotMeta,
    ).toMatchObject({ pos: '2' });
    expect(
      next.puts
        .filter((p) => p.store === 'rooms')
        .map((p) => (p.value as { roomId: string }).roomId)
        .sort(),
    ).toEqual(['!a', '!b']);
  });

  it('flush resolves after the last write', async () => {
    const { factory, transactions } = fakeIdb({ hold: true });
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');
    let flushed = false;

    store.write(delta('1'));
    void store.flush().then(() => (flushed = true));
    await tick();
    expect(flushed).toBe(false);

    transactions.filter(writes)[0].finish();
    await tick();
    expect(flushed).toBe(true);
  });

  it('an unreadable database is deleted and reopened empty', async () => {
    const { factory, deleted } = fakeIdb({ failOpens: 1 });

    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    expect(deleted).toEqual(['trinity-sliding-sync:@a:hs']);
    expect(await store.read()).toEqual({
      meta: null,
      rooms: [],
      globalAccountData: [],
      starts: [],
    });
  });

  it('opening reads only the meta record', async () => {
    const { factory, transactions } = fakeIdb();
    const first = await SlidingSyncSnapshotStore.open(factory, '@a:hs');
    first.write(delta('1', { rooms: [room('!a')] }));
    await first.flush();
    first.close();
    transactions.length = 0;

    await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    expect(transactions.map((tx) => tx.stores)).toEqual([['meta']]);
  });

  it('a snapshot of an earlier schema version is deleted and reopened empty', async () => {
    const { factory, deleted } = fakeIdb();
    const first = await SlidingSyncSnapshotStore.open(factory, '@a:hs');
    first.write({ ...delta('1'), meta: { ...meta('1'), version: 2 as 3 } });
    await first.flush();
    first.close();

    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    expect(deleted).toEqual(['trinity-sliding-sync:@a:hs']);
    expect((await store.read()).meta).toBeNull();
  });

  it('putStart keeps the newest 20', async () => {
    const { factory } = fakeIdb();
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');

    for (let i = 1; i <= 22; i++) store.putStart(start(i));
    store.putStart({ ...start(22), mode: 'classic' });
    await store.flush();
    const starts = await store.readStarts();

    expect(starts.map((s) => s.startedAt)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 3),
    );
    expect(starts.at(-1)?.mode).toBe('classic');
  });

  it('clearSnapshot drops meta, rooms and account data but keeps starts', async () => {
    const { factory } = fakeIdb();
    const store = await SlidingSyncSnapshotStore.open(factory, '@a:hs');
    store.write(delta('1', { rooms: [room('!a')] }));
    store.putStart(start(1));

    await store.clearSnapshot();
    store.write(delta('2', { rooms: [room('!b')] }));
    await store.flush();
    const snapshot = await store.read();

    expect(snapshot.rooms.map((r) => r.roomId)).toEqual(['!b']);
    expect(snapshot.starts).toHaveLength(1);
  });
});
