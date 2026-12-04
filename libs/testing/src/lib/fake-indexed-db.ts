type Key = number | string | readonly Key[];
type Handler = ((event: { target: FakeRequest }) => void) | null;

interface Row {
  readonly key: Key;
  readonly value: unknown;
}

interface StoreData {
  readonly keyPath: readonly string[] | null;
  readonly indexes: Map<string, readonly string[]>;
  rows: Map<string, Row>;
}

interface FakeRequest {
  result?: unknown;
  error?: unknown;
  transaction?: { abort(): void } | null;
  onsuccess?: Handler;
  onerror?: Handler;
  onupgradeneeded?: Handler;
  onblocked?: Handler;
}

interface FakeConnection {
  onversionchange: (() => void) | null;
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(
    name: string,
    options?: { keyPath?: readonly string[] },
  ): { createIndex(index: string, keyPath: readonly string[]): unknown };
  transaction(name: string): unknown;
  close(): void;
}

/** The kind of request `failNext` can fail, the way a full disk fails a `put`. */
export type FakeIndexedDbOperation =
  'add' | 'count' | 'delete' | 'get' | 'getAll' | 'openCursor' | 'put';

// IndexedDB orders keys by type first: numbers, then strings, then arrays.
function rank(key: Key): number {
  return typeof key === 'number' ? 0 : typeof key === 'string' ? 1 : 2;
}

function compare(a: Key, b: Key): number {
  if (rank(a) !== rank(b)) {
    return rank(a) - rank(b);
  }
  if (typeof a === 'object' && typeof b === 'object') {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = compare(a[i], b[i]);
      if (order !== 0) {
        return order;
      }
    }
    return a.length - b.length;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

class FakeKeyRange {
  constructor(
    readonly lower: Key,
    readonly upper: Key,
    readonly lowerOpen: boolean,
    readonly upperOpen: boolean,
  ) {}

  static bound(
    lower: Key,
    upper: Key,
    lowerOpen = false,
    upperOpen = false,
  ): FakeKeyRange {
    if (compare(lower, upper) > 0) {
      throw new DOMException('The lower key is above the upper', 'DataError');
    }
    return new FakeKeyRange(lower, upper, lowerOpen, upperOpen);
  }

  includes(key: Key): boolean {
    const low = compare(key, this.lower);
    const high = compare(key, this.upper);
    return (
      (this.lowerOpen ? low > 0 : low >= 0) &&
      (this.upperOpen ? high < 0 : high <= 0)
    );
  }
}

function matches(query: unknown, key: Key): boolean {
  return query === undefined
    ? true
    : query instanceof FakeKeyRange
      ? query.includes(key)
      : compare(query as Key, key) === 0;
}

function pick(value: unknown, path: readonly string[]): Key {
  return path.map((field) => (value as Record<string, Key>)[field]);
}

class FakeTransaction {
  private readonly snapshots = new Map<StoreData, Map<string, Row>>();
  private readonly waiting = new Set<FakeRequest>();
  private readonly errorListeners: NonNullable<Handler>[] = [];
  private finished = false;
  error: unknown = null;
  oncomplete: (() => void) | null = null;
  onerror: Handler = null;
  onabort: (() => void) | null = null;

  constructor(
    private readonly stores: Map<string, StoreData>,
    private readonly failures: Map<FakeIndexedDbOperation, unknown>,
  ) {
    for (const store of stores.values()) {
      this.snapshots.set(store, new Map(store.rows));
    }
    this.settleLater();
  }

  addEventListener(_type: 'error', listener: NonNullable<Handler>): void {
    this.errorListeners.push(listener);
  }

  objectStore(name: string): object {
    const store = this.stores.get(name);
    if (!store) {
      throw new DOMException(`No object store ${name}`, 'NotFoundError');
    }
    const entries = (path: readonly string[] | null, query: unknown): Row[] =>
      [...store.rows.values()]
        .map((row) => ({
          row,
          key: path ? pick(row.value, path) : row.key,
        }))
        .filter(({ key }) => matches(query, key))
        .sort((a, b) => compare(a.key, b.key))
        .map(({ row }) => row);
    const write = (value: unknown, key?: Key): Row => ({
      key: key ?? pick(value, store.keyPath ?? []),
      value,
    });
    const cursor = (rows: Row[]): FakeRequest => {
      const request: FakeRequest = {};
      let at = 0;
      const step = (): void =>
        this.run(request, 'openCursor', () => {
          const row = rows[at];
          return row
            ? {
                value: row.value,
                delete: () => store.rows.delete(JSON.stringify(row.key)),
                continue: () => {
                  at++;
                  step();
                },
              }
            : null;
        });
      step();
      return request;
    };
    const reads = (path: readonly string[] | null) => ({
      count: (query?: unknown) =>
        this.request('count', () => entries(path, query).length),
      getAll: (query?: unknown) =>
        this.request('getAll', () =>
          entries(path, query).map((row) => row.value),
        ),
      openCursor: (query?: unknown, direction?: string) => {
        const rows = entries(path, query);
        return cursor(direction === 'prev' ? rows.reverse() : rows);
      },
    });
    return {
      ...reads(null),
      index: (name: string) => {
        const path = store.indexes.get(name);
        if (!path) throw new DOMException(`No index ${name}`, 'NotFoundError');
        return reads(path);
      },
      get: (key: Key) =>
        this.request('get', () => store.rows.get(JSON.stringify(key))?.value),
      put: (value: unknown, key?: Key) =>
        this.request('put', () => {
          const row = write(value, key);
          store.rows.set(JSON.stringify(row.key), row);
        }),
      add: (value: unknown, key?: Key) =>
        this.request('add', () => {
          const row = write(value, key);
          if (store.rows.has(JSON.stringify(row.key))) {
            throw new DOMException('Key already exists', 'ConstraintError');
          }
          store.rows.set(JSON.stringify(row.key), row);
        }),
      delete: (query: unknown) =>
        this.request('delete', () => {
          for (const row of entries(null, query)) {
            store.rows.delete(JSON.stringify(row.key));
          }
        }),
    };
  }

  private request(
    operation: FakeIndexedDbOperation,
    work: () => unknown,
  ): FakeRequest {
    const request: FakeRequest = {};
    this.run(request, operation, work);
    return request;
  }

  private run(
    request: FakeRequest,
    operation: FakeIndexedDbOperation,
    work: () => unknown,
  ): void {
    if (this.finished) {
      throw new DOMException(
        'The transaction has finished',
        'TransactionInactiveError',
      );
    }
    this.waiting.add(request);
    queueMicrotask(() => {
      if (!this.waiting.delete(request)) {
        return;
      }
      try {
        if (this.failures.has(operation)) {
          const error = this.failures.get(operation);
          this.failures.delete(operation);
          throw error;
        }
        request.result = work();
      } catch (error) {
        this.fail(request, error);
        this.abort(error);
        return;
      }
      request.onsuccess?.({ target: request });
      this.settleLater();
    });
  }

  // The event reaches the transaction before the abort sets `transaction.error`.
  private fail(request: FakeRequest, error: unknown): void {
    request.error = error;
    request.onerror?.({ target: request });
    for (const listener of this.errorListeners) {
      listener({ target: request });
    }
    this.onerror?.({ target: request });
  }

  private abort(error: unknown): void {
    this.finished = true;
    for (const [store, rows] of this.snapshots) {
      store.rows = rows;
    }
    this.error = error;
    const aborted = [...this.waiting];
    this.waiting.clear();
    for (const request of aborted) {
      this.fail(request, new DOMException('Aborted', 'AbortError'));
    }
    this.onabort?.();
  }

  // A macrotask, so work continued from a request's promise can still add requests.
  private settleLater(): void {
    setTimeout(() => {
      if (!this.finished && this.waiting.size === 0) {
        this.finished = true;
        this.oncomplete?.();
      }
    }, 0);
  }
}

/**
 * An in-memory IndexedDB: jsdom ships none. It covers what Trinity's own stores use (object
 * stores with in-line or out-of-line keys, one index per key path, ranges, cursors, and a
 * transaction that rolls back on its first failed request, and a delete that open connections
 * block), not the whole specification. Transactions complete on a macrotask, so it needs real
 * timers.
 */
export function fakeIndexedDb(): {
  readonly factory: IDBFactory;
  readonly keyRange: typeof IDBKeyRange;
  /** The databases that exist now. */
  names(): string[];
  /** Fail the next request of this kind with `error`. */
  failNext(operation: FakeIndexedDbOperation, error: unknown): void;
} {
  const databases = new Map<string, Map<string, StoreData>>();
  const failures = new Map<FakeIndexedDbOperation, unknown>();

  const connections = new Map<string, Set<FakeConnection>>();
  const blockedDeletes = new Map<string, () => void>();

  const connection = (
    name: string,
    stores: Map<string, StoreData>,
  ): FakeConnection => ({
    onversionchange: null,
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (
      name: string,
      options?: { keyPath?: readonly string[] },
    ) => {
      const store: StoreData = {
        keyPath: options?.keyPath ?? null,
        indexes: new Map(),
        rows: new Map(),
      };
      stores.set(name, store);
      return {
        createIndex: (index: string, keyPath: readonly string[]) =>
          store.indexes.set(index, keyPath),
      };
    },
    transaction: (name: string) =>
      new FakeTransaction(
        new Map([...stores].filter(([store]) => store === name)),
        failures,
      ),
    close() {
      connections.get(name)?.delete(this);
      if (!connections.get(name)?.size) {
        blockedDeletes.get(name)?.();
      }
    },
  });

  // A delete asks every open connection to close, reports `blocked` while one stays open, and
  // finishes once the last one closes.
  const deleteDatabase = (name: string): FakeRequest => {
    const request: FakeRequest = {};
    const finish = () => {
      blockedDeletes.delete(name);
      databases.delete(name);
      request.onsuccess?.({ target: request });
    };
    queueMicrotask(() => {
      for (const open of [...(connections.get(name) ?? [])]) {
        open.onversionchange?.();
      }
      if (connections.get(name)?.size) {
        blockedDeletes.set(name, finish);
        request.onblocked?.({ target: request });
        return;
      }
      finish();
    });
    return request;
  };

  const open = (name: string): FakeRequest => {
    const request: FakeRequest = {};
    queueMicrotask(() => {
      const existing = databases.get(name);
      const stores = existing ?? new Map<string, StoreData>();
      const opened = connection(name, stores);
      request.result = opened;
      if (!existing) {
        let aborted = false;
        request.transaction = { abort: () => (aborted = true) };
        request.onupgradeneeded?.({ target: request });
        request.transaction = null;
        if (aborted) {
          request.result = undefined;
          request.error = new DOMException('Aborted', 'AbortError');
          request.onerror?.({ target: request });
          return;
        }
        databases.set(name, stores);
      }
      connections.set(name, (connections.get(name) ?? new Set()).add(opened));
      request.onsuccess?.({ target: request });
    });
    return request;
  };

  return {
    factory: { open, deleteDatabase } as unknown as IDBFactory,
    keyRange: FakeKeyRange as unknown as typeof IDBKeyRange,
    names: () => [...databases.keys()],
    failNext: (operation, error) => failures.set(operation, error),
  };
}
