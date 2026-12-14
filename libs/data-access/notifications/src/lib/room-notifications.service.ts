import { Injectable, effect, inject, signal } from '@angular/core';
import { ClientEvent, type MatrixClient } from 'matrix-js-sdk';
import { Observable, defer, from, map, throwError } from 'rxjs';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { ownedProjection } from '@trinity/runtime/projection';
import {
  assertRulesAreWritable,
  modeForClient,
  restoreRules,
  rulesForMode,
  rulesMatchSnapshot,
  snapshotRules,
  writeMode,
  type RoomNotifyMode,
} from './room-push-rules';
import { notSignedInError } from '@trinity/util/matrix';

export type { RoomNotifyMode } from './room-push-rules';

export type RoomNotifyDisplayMode = RoomNotifyMode | 'mixed';

/** A failed room-notification write, including whether the prior server state was restored. */
export class RoomNotificationUpdateError extends Error {
  constructor(
    cause: unknown,
    readonly restored: boolean,
  ) {
    super(
      cause instanceof Error
        ? cause.message
        : 'Could not update notifications.',
      { cause },
    );
    this.name = 'RoomNotificationUpdateError';
  }
}

/** Reads and writes a room's notification level via Matrix push rules: the preference, not delivery. */
@Injectable({ providedIn: 'root' })
export class RoomNotificationsService {
  private readonly matrix = inject(MatrixClientService);
  private readonly _revision = signal(0);
  private readonly boundClients = new Set<MatrixClient>();
  /** Push-rule refreshes replace an account's whole cache, so writes share one queue. */
  private updateQueue: Promise<void> = Promise.resolve();
  private connected = false;

  private readonly onAccountData = (): void => this.bumpRevision();
  private readonly activeProjection = projectFromClient({
    id: 'notifications.room-rules',
    matrix: this.matrix,
    bind: (client) => client.on(ClientEvent.AccountData, this.onAccountData),
    unbind: (client) => client.off(ClientEvent.AccountData, this.onAccountData),
    rebuild: () => {
      this.rebindClients();
      this.bumpRevision();
    },
    reset: () => this.bumpRevision(),
  });

  constructor() {
    /** Keep listeners aligned with the full live account set, including background accounts. */
    effect(() => {
      // Optional only for narrow unit-test doubles; production always exposes the signal.
      this.matrix.accountIds?.();
      if (this.connected) {
        this.rebindClients();
      }
    });
  }

  /** Cold rule projection retained by the named Notification session lifetime. */
  runProjection(): Observable<void> {
    return ownedProjection(
      () => this.connect(),
      () => this.disconnect(),
    );
  }

  /** Reconcile the retained rules projection without replacing its listener owner. */
  retryProjection(): void {
    this.activeProjection.schedule();
  }

  private connect(): void {
    this.connected = true;
    this.activeProjection.connect();
    this.rebindClients();
    this.bumpRevision();
  }

  private disconnect(): void {
    this.connected = false;
    for (const client of this.boundClients) {
      client.off(ClientEvent.AccountData, this.onAccountData);
    }
    this.boundClients.clear();
    this.activeProjection.disconnect();
  }

  /** The room's current notification mode, derived from its push rules. Pass `accountId`
   * for a room owned by a non-active account (the mixed-account view) so the mode is read
   * from the account that actually holds the rules. */
  modeFor(roomId: string, accountId?: string): RoomNotifyMode {
    // A template call becomes a signal consumer. The app is zoneless, so the SDK's
    // AccountData callback must write a signal or another device's change stays invisible
    // until the next change detection.
    this._revision();
    const client = this.clientOwning(accountId);
    return client ? modeForClient(client, roomId) : 'all';
  }

  /** Aggregate the state represented by one merged room row. */
  modeForAccounts(
    roomId: string,
    accountIds?: readonly string[],
  ): RoomNotifyDisplayMode {
    const ids = accountIds?.length ? [...new Set(accountIds)] : [undefined];
    const modes = ids.map((accountId) => this.modeFor(roomId, accountId));
    const first = modes[0] ?? 'all';
    return modes.every((mode) => mode === first) ? first : 'mixed';
  }

  /**
   * Refresh and read one exact Account-and-Room notification mode from its homeserver.
   *
   * Unlike {@link modeFor}, never turns a missing Account into the guessed default `all`,
   * so unavailable and failed reads stay distinguishable from a real server answer. Cold
   * and finite.
   */
  readMode(roomId: string, accountId: string): Observable<RoomNotifyMode> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => new Error('This account is not available.'));
      }
      return from(this.refreshRules(client)).pipe(
        map(() => {
          assertRulesAreWritable(client, roomId);
          return modeForClient(client, roomId);
        }),
      );
    });
  }

  /**
   * Apply a notification mode by (re)writing the room's push rules. Cold. Refreshes the
   * cached rules so {@link modeFor} reflects the change before the `m.push_rules`
   * account-data echo arrives on sync.
   */
  setMode(
    roomId: string,
    mode: RoomNotifyMode,
    accountId?: string,
  ): Observable<void> {
    return this.setModeForAccounts(
      roomId,
      mode,
      accountId ? [accountId] : undefined,
    );
  }

  /**
   * Apply one mode to every account represented by a merged room row. If any homeserver
   * write fails, every affected push rule is restored exactly so the row cannot split into
   * contradictory per-account states or lose a custom server-side detail.
   */
  setModeForAccounts(
    roomId: string,
    mode: RoomNotifyMode,
    accountIds?: readonly string[],
  ): Observable<void> {
    return defer(() => {
      const activeId = this.activeAccountId();
      const ids = accountIds?.length
        ? [...new Set(accountIds)]
        : activeId
          ? [activeId]
          : [];
      if (!ids.length) {
        return throwError(() => notSignedInError());
      }
      return from(this.enqueueModeUpdate(ids, roomId, mode));
    });
  }

  /** The client owning a room: the named account's, else the active one. */
  private clientOwning(accountId?: string): MatrixClient | null {
    if (accountId) {
      return this.matrix.clientFor(accountId);
    }
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }

  private activeAccountId(): string | null {
    if (!this.matrix.isInitialized) {
      return null;
    }
    return (
      this.matrix.activeUserId?.() ?? this.matrix.instance.getUserId() ?? null
    );
  }

  private async applyModes(
    clients: readonly MatrixClient[],
    roomId: string,
    mode: RoomNotifyMode,
  ): Promise<void> {
    // The SDK cache can lag a write made by another device: read every homeserver before
    // the rollback snapshot, and start no cross-account transaction unless every target
    // has a trustworthy pre-write state.
    const initialRefreshes = await Promise.allSettled(
      clients.map((client) => this.refreshRules(client)),
    );
    const refreshFailure = initialRefreshes.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (refreshFailure) {
      throw new RoomNotificationUpdateError(refreshFailure.reason, true);
    }

    const targets = clients.map((client) => ({
      client,
      previous: snapshotRules(client, roomId),
    }));
    try {
      for (const { client } of targets) {
        assertRulesAreWritable(client, roomId);
      }
    } catch (error) {
      throw new RoomNotificationUpdateError(error, true);
    }
    const updates = await Promise.allSettled(
      targets.map(({ client }) => this.writeAndRefresh(client, roomId, mode)),
    );
    const failure = updates.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (!failure) {
      return;
    }

    // A mode change can span two Matrix endpoints. Re-read the server state before
    // compensating, then restore every account, including peers that succeeded, so a merged
    // row stays one coherent preference.
    const restorations = await Promise.allSettled(
      targets.map(async ({ client, previous }) => {
        await this.refreshRules(client);
        await restoreRules(
          client,
          roomId,
          previous,
          rulesForMode(previous, roomId, mode),
        );
        await this.refreshRules(client);
        if (!rulesMatchSnapshot(client, roomId, previous)) {
          throw new Error(
            'The previous notification setting was not restored.',
          );
        }
      }),
    );
    const restored = restorations.every(
      (result) => result.status === 'fulfilled',
    );
    if (!restored) {
      // Even when compensation fails, expose the homeserver's latest state, not a stale
      // pre-write cache.
      await Promise.allSettled(
        targets.map(({ client }) => this.refreshRules(client)),
      );
    }
    throw new RoomNotificationUpdateError(failure.reason, restored);
  }

  /**
   * Serialize every push-rule write. A refresh replaces the client's complete ruleset, so
   * room-scoped queues could race each other's cache assignments. Account ids, not SDK
   * clients, are captured so a queued update can use a replacement client after reauth.
   */
  private enqueueModeUpdate(
    accountIds: readonly string[],
    roomId: string,
    mode: RoomNotifyMode,
  ): Promise<void> {
    const current = this.updateQueue
      .catch(() => undefined)
      .then(() => {
        const clients = accountIds.map((accountId) =>
          this.matrix.clientFor(accountId),
        );
        if (clients.some((client) => !client)) {
          throw notSignedInError();
        }
        return this.applyModes(
          clients.map((client) => client as MatrixClient),
          roomId,
          mode,
        );
      });
    this.updateQueue = current;
    return current;
  }

  private async writeAndRefresh(
    client: MatrixClient,
    roomId: string,
    mode: RoomNotifyMode,
  ): Promise<void> {
    await writeMode(client, roomId, mode);
    await this.refreshRules(client);
    if (modeForClient(client, roomId) !== mode) {
      throw new Error('The homeserver did not apply the notification setting.');
    }
  }

  private async refreshRules(client: MatrixClient): Promise<void> {
    // matrix-js-sdk also assigns this internally; the explicit assignment serves narrow test
    // doubles.
    client.pushRules = await client.getPushRules();
    this.bumpRevision();
  }

  private rebindClients(): void {
    // `all()` is always populated in production; undefined (narrow test doubles) means no
    // accounts.
    const accounts = this.matrix.all?.() ?? [];
    const activeClient = this.activeProjection.client();
    const next = new Set(
      accounts
        .map((account) => account.client)
        .filter((client) => client !== activeClient),
    );
    for (const client of this.boundClients) {
      if (!next.has(client)) {
        client.off(ClientEvent.AccountData, this.onAccountData);
        this.boundClients.delete(client);
      }
    }
    for (const client of next) {
      if (!this.boundClients.has(client)) {
        client.on(ClientEvent.AccountData, this.onAccountData);
        this.boundClients.add(client);
      }
    }
  }

  private bumpRevision(): void {
    this._revision.update((revision) => revision + 1);
  }
}
