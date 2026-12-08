// The key queries a session claim may have to wait for: which ones matrix-js-sdk holds, which
// may still be on their way, and the wait itself. The machine stand-in (machine.ts) reports
// each change at the point it happens; nothing here awaits between a report and its effect.
import { RequestType } from '@matrix-org/matrix-sdk-crypto-wasm-real';

import type { RequestJson } from './convert';
import type { MachineCall } from './trust';
import { checked, isObject } from './types';

/** How long a session claim waits for a user's key query: the crate's `KEYS_QUERY_WAIT_TIME`. */
const KEYS_QUERY_WAIT_MS = 5_000;

/** The users a `/keys/query` body names; none when it does not parse. */
function queriedUsers(body: string): ReadonlySet<string> {
  try {
    const keys: unknown = (JSON.parse(body) as { device_keys?: unknown })
      .device_keys;
    return new Set(isObject(keys) ? Object.keys(keys) : []);
  } catch {
    return new Set();
  }
}

/**
 * One `outgoingRequests` call, from its start: `answered`, or `failed` when the call or
 * `answered` throws; then `ended`.
 */
export interface KeysQueryFetch {
  answered(requests: readonly RequestJson[]): void;
  failed(): void;
  ended(): void;
}

export class KeysQueryWait {
  readonly #call: MachineCall;
  /** Whether the machine is lost or closed: nothing is waited for then. */
  readonly #stopped: () => boolean;
  /** Key queries matrix-js-sdk holds and has not answered: request id to the users named. */
  #keysQueries = new Map<string, ReadonlySet<string>>();
  /** `outgoingRequests` calls not yet answered: their queries are not known yet. */
  #requestFetches = 0;
  /**
   * Users who may have got a key query to make since the last `outgoingRequests` call, which no
   * fetch has held yet: first tracked here, or with a changed device list in a sync.
   */
  #dirtiedSinceFetch = new Set<string>();
  /** As `#dirtiedSinceFetch`, for every user: `markAllTrackedUsersAsDirty` since that call. */
  #allDirtiedSinceFetch = false;
  /** Every user `updateTrackedUsers` was given: the crate only makes a query for a new one. */
  readonly #tracked = new Set<string>();
  readonly #keysQueryWaiters: (() => void)[] = [];

  public constructor(call: MachineCall, stopped: () => boolean) {
    this.#call = call;
    this.#stopped = stopped;
  }

  /** Wakes every waiter to look again; also for a machine that was just lost or closed. */
  public changed(): void {
    for (const done of this.#keysQueryWaiters.splice(0)) done();
  }

  /** A sync named `user` with a changed device list. */
  public dirtied(user: string): void {
    this.#dirtiedSinceFetch.add(user);
  }

  public allDirtied(): void {
    this.#allDirtiedSinceFetch = true;
  }

  /** Before the `updateTrackedUsers` call for `users`. */
  public tracking(users: readonly string[]): void {
    for (const user of users)
      if (!this.#tracked.has(user)) this.#dirtiedSinceFetch.add(user);
  }

  /** After the `updateTrackedUsers` call for `users` answered. */
  public tracked(users: readonly string[]): void {
    for (const user of users) this.#tracked.add(user);
  }

  public fetch(): KeysQueryFetch {
    this.#requestFetches++;
    const dirtied = this.#dirtiedSinceFetch;
    const allDirtied = this.#allDirtiedSinceFetch;
    this.#dirtiedSinceFetch = new Set();
    this.#allDirtiedSinceFetch = false;
    return {
      answered: (requests) => {
        // A query never answered (its HTTP request failed) comes again here, under a new id.
        this.#keysQueries = new Map(
          requests
            .filter(({ type }) => type === RequestType.KeysQuery)
            .map(({ id, body }) => [id ?? '', queriedUsers(body)]),
        );
      },
      failed: () => {
        // No fetch has held their queries after all.
        for (const user of dirtied) this.#dirtiedSinceFetch.add(user);
        this.#allDirtiedSinceFetch ||= allDirtied;
      },
      ended: () => {
        this.#requestFetches--;
        this.changed();
      },
    };
  }

  /** `markRequestAsSent` answered for `requestId`. */
  public sent(requestId: string): void {
    if (this.#keysQueries.delete(requestId)) this.changed();
  }

  /**
   * Waits for the key queries a session claim for `users` depends on, and resolves to the users
   * still without an answer after `KEYS_QUERY_WAIT_MS`, for the claim to leave out. The crate
   * waits inside `getMissingSessions` for the key query of a user with no known device, and
   * WASM answers that query meanwhile; here a machine's calls run one at a time, so the
   * `markRequestAsSent` that ends the wait would queue behind the claim. A query may be on its
   * way for a user dirtied since the last fetch, while a fetch runs, and until its answer.
   */
  public async unanswered(users: readonly string[]): Promise<Set<string>> {
    const deadline = Date.now() + KEYS_QUERY_WAIT_MS;
    const changed = async (): Promise<boolean> => {
      if (this.#stopped() || Date.now() >= deadline) return false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((done) => {
        this.#keysQueryWaiters.push(done);
        timer = setTimeout(done, deadline - Date.now());
      });
      clearTimeout(timer);
      return true;
    };
    const queried = (user: string) =>
      this.#allDirtiedSinceFetch ||
      this.#dirtiedSinceFetch.has(user) ||
      [...this.#keysQueries.values()].some((named) => named.has(user));
    while (this.#requestFetches > 0 && (await changed()));
    const suspects = users.filter(queried);
    if (suspects.length === 0) return new Set();
    let waiting = checked<string[]>(
      'usersWithoutDevices',
      await this.#call('usersWithoutDevices', { users: suspects }),
      (value) =>
        Array.isArray(value) && value.every((user) => typeof user === 'string'),
    );
    for (;;) {
      if (this.#requestFetches === 0) waiting = waiting.filter(queried);
      if (waiting.length === 0 || !(await changed())) return new Set(waiting);
    }
  }
}
