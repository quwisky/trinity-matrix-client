import { Injectable, computed, inject, signal } from '@angular/core';
import { ClientEvent, SyncState } from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { Observable, defer, from } from 'rxjs';
import {
  TrustCryptoPort,
  type TrustCryptoApi,
  type TrustMatrixClient,
} from '@trinity/data-access/matrix-client';
import type { ProjectionReconcileContext } from '@trinity/runtime/projection';
import { KeyBackupAnswer } from './key-backup-answer';
import { recoverTrustOperation } from './trust-operation-error';
import { readTrustSnapshot } from './trust-snapshot';
import { deriveVerifyBlock } from './verify-block';

/**
 * Where this device stands relative to the Account's encryption setup.
 * `needs-verification`: the Account has an identity published elsewhere and no recovery;
 * only verifying with a device that holds it (or an explicit reset) helps.
 */
export type TrustStatus =
  'unknown' | 'ready' | 'needs-setup' | 'needs-recovery' | 'needs-verification';

/** One coherent read of the active Account's authoritative crypto state. */
export interface TrustHealthSnapshot {
  readonly status: Exclude<TrustStatus, 'unknown'>;
  /**
   * Null while the device is `ready`, backs up nowhere, and the homeserver has not yet said
   * whether there is a key backup.
   */
  readonly keyBackupActive: boolean | null;
  readonly thisDeviceVerified: boolean;
  /**
   * The Account has no recovery and its published identity's private keys are on
   * another device, not this one. Local-only, like the `needs-verification` decision;
   * false whenever recovery exists or the device is ready.
   */
  readonly identityElsewhere: boolean;
  /**
   * This device holds the private user-signing key, the one that signs another user's
   * identity. `status` cannot stand in for it: a device verified by emoji on an Account
   * with recovery is `ready` without the key, and one holding every key with no recovery
   * is `needs-setup`.
   */
  readonly canSignUsers: boolean;
  /**
   * Secret storage holds the cross-signing private keys under its default key, so the
   * recovery key can supply them. False for a default key with nothing behind it (a setup
   * or reset that stopped early): {@link TrustService.recoverWithKey} refuses that key.
   */
  readonly recoveryHoldsKeys: boolean;
}

/**
 * Current Trust availability. Stale values are separated from `current`, so consumers
 * cannot accidentally treat a retained last-known view as an authoritative decision.
 */
export type TrustHealth =
  | {
      readonly availability: 'coherent';
      readonly current: TrustHealthSnapshot;
      readonly stale: null;
    }
  | {
      readonly availability: 'stale';
      readonly current: null;
      readonly stale: TrustHealthSnapshot;
    }
  | {
      readonly availability: 'unavailable';
      readonly current: null;
      readonly stale: null;
    };

const UNAVAILABLE_TRUST_HEALTH: TrustHealth = Object.freeze({
  availability: 'unavailable',
  current: null,
  stale: null,
});

/**
 * The crypto and account-data events that can move an Account's trust status. The
 * active-Account projection and the per-Account summaries react to the same list.
 */
export const TRUST_HEALTH_EVENTS = [
  CryptoEvent.KeysChanged,
  CryptoEvent.UserTrustStatusChanged,
  CryptoEvent.KeyBackupStatus,
  // Recovery and secret gossip cache this key alongside the cross-signing privates.
  CryptoEvent.KeyBackupDecryptionKeyCached,
  CryptoEvent.DevicesUpdated,
  // Restored /sync may contain old secrets until fresh account data arrives.
  ClientEvent.AccountData,
] as const;

/** Internal active-Account projection behind {@link TrustService}'s health facade. */
@Injectable({ providedIn: 'root' })
export class TrustHealthService {
  private readonly cryptoPort = inject(TrustCryptoPort);

  private readonly keyBackupAnswer = new KeyBackupAnswer();

  private readonly _health = signal<TrustHealth>(UNAVAILABLE_TRUST_HEALTH);
  readonly health = this._health.asReadonly();
  readonly status = computed(() => this.health().current?.status ?? 'unknown');
  readonly keyBackupActive = computed(
    () => this.health().current?.keyBackupActive ?? null,
  );
  readonly thisDeviceVerified = computed(
    () => this.health().current?.thisDeviceVerified ?? null,
  );
  /** Whether verifying another user from this device would sign them; null while unknown. */
  readonly canSignUsers = computed(
    () => this.health().current?.canSignUsers ?? null,
  );
  /** What stands where Verify would be on a device that cannot sign users; null while unknown. */
  readonly verifyBlock = computed(() => {
    const current = this.health().current;
    return current ? deriveVerifyBlock(current) : null;
  });
  /**
   * This device is verified but setup would replace the identity another device holds,
   * so recovery can only be set up there (or the identity explicitly reset).
   */
  readonly recoverySetupElsewhere = computed(() => {
    const current = this.health().current;
    return (
      current?.status === 'needs-setup' &&
      current.thisDeviceVerified &&
      current.identityElsewhere
    );
  });

  /** Back in touch with the homeserver: a read asks again about a key backup not known yet. */
  private readonly onSync = (
    state: SyncState,
    previous: SyncState | null,
  ): void => {
    const recovered =
      state === SyncState.Syncing && previous !== SyncState.Syncing;
    if (recovered && this.health().current?.keyBackupActive === null) {
      this.projection.schedule();
    }
  };

  /**
   * Monotonic token so a slow status run cannot overwrite a newer one, even within one
   * projection generation.
   */
  private statusGeneration = 0;

  private readonly projection = this.cryptoPort.project({
    id: 'trust.health',
    events: TRUST_HEALTH_EVENTS,
    rebuild: (client, context) =>
      defer(() => from(this.reconcileProjection(client, context))),
    bind: (client) => client.on(ClientEvent.Sync, this.onSync),
    unbind: (client) => client.off(ClientEvent.Sync, this.onSync),
    reset: () => {
      this.statusGeneration++;
      this._health.set(UNAVAILABLE_TRUST_HEALTH);
    },
  });

  runProjection(): Observable<void> {
    return this.projection.run();
  }

  /** Explicit command: unlike event reconciliation, a failed read is visible to callers. */
  refresh(): Observable<void> {
    return defer(() => {
      const context = this.cryptoPort.isAvailable()
        ? this.cryptoPort.active()
        : null;
      return from(
        this.refreshCurrent(context?.client ?? null, context?.crypto ?? null),
      );
    }).pipe(recoverTrustOperation('refresh-health'));
  }

  /** Best-effort internal reconciliation after a completed Trust mutation. */
  async reconcile(projectedClient?: TrustMatrixClient): Promise<void> {
    const context = projectedClient
      ? {
          client: projectedClient,
          crypto: projectedClient.getCrypto() ?? null,
        }
      : this.cryptoPort.isAvailable()
        ? this.cryptoPort.active()
        : null;
    try {
      await this.refreshCurrent(
        context?.client ?? null,
        context?.crypto ?? null,
      );
    } catch {
      // The mutation remains authoritative. Its follow-up view is explicitly stale or
      // unavailable, while the session projection owns visible recovery. This read may have
      // superseded one of the projection's, which then ended without publishing.
      this.projection.schedule();
    }
  }

  /** Retry the retained projection rather than pretending a standalone refresh reattached it. */
  retryProjection(): void {
    this.projection.schedule();
  }

  private async reconcileProjection(
    client: TrustMatrixClient,
    context: ProjectionReconcileContext,
  ): Promise<void> {
    const generation = ++this.statusGeneration;
    try {
      const crypto = client.getCrypto() ?? null;
      if (!crypto)
        throw new Error('Trust crypto is unavailable for the active Account.');
      const snapshot = await this.readSnapshot(client, crypto);
      if (generation !== this.statusGeneration) return;
      context.publish(() => this.publishSnapshot(snapshot));
    } catch (cause) {
      if (generation === this.statusGeneration) {
        context.publish(() => this.publishFailure());
      }
      throw cause;
    }
  }

  private async refreshCurrent(
    client: TrustMatrixClient | null,
    crypto: TrustCryptoApi | null,
  ): Promise<void> {
    const generation = ++this.statusGeneration;
    try {
      const snapshot = await this.readSnapshot(client, crypto);
      if (generation === this.statusGeneration) this.publishSnapshot(snapshot);
    } catch (cause) {
      if (generation === this.statusGeneration) this.publishFailure();
      throw cause;
    }
  }

  private async readSnapshot(
    client: TrustMatrixClient | null,
    crypto: TrustCryptoApi | null,
  ): Promise<TrustHealthSnapshot | null> {
    if (!client || !crypto) return null;
    // Taken first: an answer that arrives during the read belongs to the read it schedules.
    const answerKnown = this.keyBackupAnswer.isKnown(client);
    const snapshot = await readTrustSnapshot(client, crypto);
    if (
      snapshot.status !== 'ready' ||
      snapshot.keyBackupActive ||
      answerKnown
    ) {
      return snapshot;
    }
    void this.learnKeyBackup(client, crypto);
    return { ...snapshot, keyBackupActive: null };
  }

  /** In the background: the status never waits for the homeserver. */
  private async learnKeyBackup(
    client: TrustMatrixClient,
    crypto: TrustCryptoApi,
  ): Promise<void> {
    if (await this.keyBackupAnswer.ask(client, crypto)) {
      this.projection.schedule();
    }
  }

  private publishSnapshot(snapshot: TrustHealthSnapshot | null): void {
    this._health.set(
      snapshot
        ? { availability: 'coherent', current: snapshot, stale: null }
        : UNAVAILABLE_TRUST_HEALTH,
    );
  }

  private publishFailure(): void {
    const previous = this._health();
    const stale = previous.current ?? previous.stale;
    this._health.set(
      stale
        ? { availability: 'stale', current: null, stale }
        : UNAVAILABLE_TRUST_HEALTH,
    );
  }
}
