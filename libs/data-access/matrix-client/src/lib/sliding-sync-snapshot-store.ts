import type { IMinimalEvent } from 'matrix-js-sdk';
import { slidingSyncSnapshotDbName } from '@trinity/util/matrix';
import {
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotDelta,
  type SnapshotMeta,
  type SnapshotRoom,
} from './sliding-sync-snapshot';

export type SyncMode = 'classic' | 'sliding-fresh' | 'sliding-resumed';

export interface SyncStartRecord {
  readonly startedAt: number;
  readonly mode: SyncMode;
  readonly fromSnapshot: boolean;
  readonly msToFirstRooms: number | null;
  readonly msToFirstServerResponse: number | null;
}

export interface SlidingSyncSnapshot {
  readonly meta: SnapshotMeta | null;
  readonly rooms: readonly SnapshotRoom[];
  readonly globalAccountData: readonly IMinimalEvent[];
  readonly starts: readonly SyncStartRecord[];
}

/** The object stores' layout. Raising it makes the open wait for tabs that hold the old one. */
const DATABASE_VERSION = 1;
const META_KEY = 'current';
const MAX_STARTS = 20;

function mergeBy<T>(
  older: readonly T[],
  newer: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const byKey = new Map(older.map((item) => [keyOf(item), item]));
  for (const item of newer) byKey.set(keyOf(item), item);
  return [...byKey.values()];
}

/** Folds `newer` over `older`: one delta that writes what both would have written. */
export function mergeDeltas(
  older: SnapshotDelta,
  newer: SnapshotDelta,
): SnapshotDelta {
  const resent = new Set(newer.rooms.map((r) => r.roomId));
  const removed = new Set(newer.removedRoomIds);
  return {
    meta: newer.meta,
    rooms: mergeBy(
      older.rooms.filter((r) => !removed.has(r.roomId)),
      newer.rooms,
      (r) => r.roomId,
    ),
    removedRoomIds: [
      ...new Set([...older.removedRoomIds, ...newer.removedRoomIds]),
    ].filter((id) => !resent.has(id)),
    globalAccountData: mergeBy(
      older.globalAccountData,
      newer.globalAccountData,
      (e) => e.type,
    ),
  };
}

const requestResult = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const transactionDone = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

const oldestFirst = (starts: unknown[]): SyncStartRecord[] =>
  (starts as SyncStartRecord[]).sort((a, b) => a.startedAt - b.startedAt);

function openDatabase(idb: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idb.open(name, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('meta');
      db.createObjectStore('rooms', { keyPath: 'roomId' });
      db.createObjectStore('accountData', { keyPath: 'type' });
      db.createObjectStore('starts', { keyPath: 'startedAt' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** A blocked delete rejects: waiting on another tab would stall the account start. */
function deleteDatabase(idb: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = idb.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`deleting ${name} is blocked`));
  });
}

interface Batch {
  delta: SnapshotDelta | null;
}

/**
 * One account's snapshot database. Writes are serialized, and writes queued while one is
 * running merge into a single transaction, so a burst of responses costs one commit.
 */
export class SlidingSyncSnapshotStore {
  private chain: Promise<unknown> = Promise.resolve();
  /** The queued batch no step has taken yet. */
  private waitingBatch: Batch | null = null;
  /** A delta whose transaction failed, folded into the next one so no change is lost. */
  private carry: SnapshotDelta | null = null;

  private constructor(private readonly db: IDBDatabase) {}

  static async open(
    idb: IDBFactory,
    userId: string,
  ): Promise<SlidingSyncSnapshotStore> {
    const name = slidingSyncSnapshotDbName(userId);
    const attempt = async () => {
      const store = new SlidingSyncSnapshotStore(await openDatabase(idb, name));
      try {
        const meta = await requestResult<SnapshotMeta | undefined>(
          store.db
            .transaction('meta', 'readonly')
            .objectStore('meta')
            .get(META_KEY),
        );
        if (meta && meta.version !== SNAPSHOT_SCHEMA_VERSION) {
          throw new Error('snapshot schema version mismatch');
        }
      } catch (error) {
        store.close();
        throw error;
      }
      return store;
    };
    try {
      return await attempt();
    } catch {
      await deleteDatabase(idb, name);
      return attempt();
    }
  }

  async read(): Promise<SlidingSyncSnapshot> {
    const tx = this.db.transaction(
      ['meta', 'rooms', 'accountData', 'starts'],
      'readonly',
    );
    const [meta, rooms, globalAccountData, starts] = await Promise.all([
      requestResult(tx.objectStore('meta').get(META_KEY)),
      requestResult(tx.objectStore('rooms').getAll()),
      requestResult(tx.objectStore('accountData').getAll()),
      requestResult(tx.objectStore('starts').getAll()),
    ]);
    return {
      meta: meta ?? null,
      rooms,
      globalAccountData,
      starts: oldestFirst(starts),
    };
  }

  async readStarts(): Promise<SyncStartRecord[]> {
    const tx = this.db.transaction('starts', 'readonly');
    return oldestFirst(await requestResult(tx.objectStore('starts').getAll()));
  }

  write(delta: SnapshotDelta): void {
    if (this.waitingBatch) {
      this.waitingBatch.delta = this.waitingBatch.delta
        ? mergeDeltas(this.waitingBatch.delta, delta)
        : delta;
      return;
    }
    const batch: Batch = { delta };
    this.waitingBatch = batch;
    void this.enqueue(async () => {
      if (this.waitingBatch === batch) this.waitingBatch = null;
      if (!batch.delta) return;
      const merged = this.carry
        ? mergeDeltas(this.carry, batch.delta)
        : batch.delta;
      this.carry = null;
      try {
        await this.commit(merged);
      } catch {
        this.carry = merged;
      }
    }).catch(() => undefined);
  }

  putStart(record: SyncStartRecord): void {
    void this.enqueue(async () => {
      const tx = this.db.transaction('starts', 'readwrite');
      const store = tx.objectStore('starts');
      store.put(record);
      const keys = (await requestResult(store.getAllKeys())) as number[];
      const oldestFirstKeys = keys.sort((a, b) => a - b);
      const excess = Math.max(0, keys.length - MAX_STARTS);
      for (const key of oldestFirstKeys.slice(0, excess)) store.delete(key);
      await transactionDone(tx);
    }).catch(() => undefined);
  }

  /** Settles when everything queued so far is written; failures are swallowed. */
  async flush(): Promise<void> {
    await this.chain;
  }

  /** Drops meta, rooms and account data, not the start history. */
  clearSnapshot(): Promise<void> {
    // A batch still waiting is superseded; later writes open a new one after the clear.
    if (this.waitingBatch) this.waitingBatch.delta = null;
    this.waitingBatch = null;
    this.carry = null;
    return this.enqueue(async () => {
      const tx = this.db.transaction(
        ['meta', 'rooms', 'accountData'],
        'readwrite',
      );
      for (const name of ['meta', 'rooms', 'accountData']) {
        tx.objectStore(name).clear();
      }
      await transactionDone(tx);
    });
  }

  close(): void {
    this.db.close();
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    const result = this.chain.then(step);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async commit(delta: SnapshotDelta): Promise<void> {
    const tx = this.db.transaction(
      ['meta', 'rooms', 'accountData'],
      'readwrite',
    );
    tx.objectStore('meta').put(delta.meta, META_KEY);
    const rooms = tx.objectStore('rooms');
    for (const id of delta.removedRoomIds) rooms.delete(id);
    for (const room of delta.rooms) rooms.put(room);
    const accountData = tx.objectStore('accountData');
    for (const event of delta.globalAccountData) accountData.put(event);
    await transactionDone(tx);
  }
}
