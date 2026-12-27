import { Injectable, inject, type Signal } from '@angular/core';
import type { EmittedEvents, MatrixClient } from 'matrix-js-sdk';
import type { CryptoApi } from 'matrix-js-sdk/lib/crypto-api';
import type { Observable } from 'rxjs';
import type { ProjectionReconcileContext } from '@trinity/runtime/projection';
import { MatrixClientService } from './matrix-client.service';
import { projectFromClient } from './project-from-client';
import type { SecretStorageKeyHolder } from './secret-storage-key-holder';

/** Crypto protocol operations owned by Trust; SDK/runtime lifecycle is intentionally absent. */
export type TrustCryptoApi = Pick<
  CryptoApi,
  | 'bootstrapCrossSigning'
  | 'bootstrapSecretStorage'
  | 'checkKeyBackupAndEnable'
  | 'deleteKeyBackupVersion'
  | 'isKeyBackupTrusted'
  | 'createRecoveryKeyFromPassphrase'
  | 'crossSignDevice'
  | 'exportRoomKeysAsJson'
  | 'exportSecretsBundle'
  | 'getActiveSessionBackupVersion'
  | 'getCrossSigningKeyId'
  | 'getCrossSigningStatus'
  | 'getDeviceVerificationStatus'
  | 'getKeyBackupInfo'
  | 'getUserCrossSigningKeys'
  | 'getUserDeviceInfo'
  | 'getUserVerificationStatus'
  | 'getVerificationRequestsToDeviceInProgress'
  | 'importRoomKeysAsJson'
  | 'importSecretsBundle'
  | 'isCrossSigningReady'
  | 'isDehydrationSupported'
  | 'isSecretStorageReady'
  | 'loadSessionBackupPrivateKeyFromSecretStorage'
  | 'pinCurrentUserIdentity'
  | 'requestDeviceVerification'
  | 'requestOwnUserVerification'
  | 'requestVerificationDM'
  | 'resetEncryption'
  | 'startDehydration'
  | 'userHasCrossSigningKeys'
  | 'withdrawVerificationRequirement'
>;

/** Matrix protocol surface needed by Trust; account and sync lifecycle methods are absent. */
export type TrustMatrixClient = Pick<
  MatrixClient,
  | 'deleteDevice'
  | 'downloadKeysForUsers'
  | 'getAccountData'
  | 'getDeviceId'
  | 'getDevices'
  | 'getFallbackAuthUrl'
  | 'getUserId'
  | 'isUserIgnored'
  | 'off'
  | 'on'
  | 'setDeviceDetails'
> & {
  readonly http: Pick<MatrixClient['http'], 'authedRequest'>;
  readonly secretStorage: MatrixClient['secretStorage'];
  getCrypto(): TrustCryptoApi | undefined;
};

/**
 * One synchronous view of the active Account's already-started crypto machine.
 *
 * Trust may use this view for protocol work, but it cannot start, stop, add, remove, or
 * switch Accounts. Matrix Runtime retains those lifecycle operations.
 */
export interface ActiveTrustCrypto {
  readonly client: TrustMatrixClient;
  readonly crypto: TrustCryptoApi | null;
}

/** A Trust projection with Matrix Runtime supplied and raw SDK clients kept behind the adapter. */
export interface TrustCryptoProjectionConfig {
  readonly id: string;
  readonly rebuild?: (
    client: TrustMatrixClient,
    context: ProjectionReconcileContext,
  ) => void | Observable<void>;
  readonly events?: readonly EmittedEvents[];
  readonly bind?: (client: TrustMatrixClient) => void;
  readonly unbind?: (client: TrustMatrixClient) => void;
  readonly reset?: () => void;
  readonly reprojectOnSwitch?: boolean;
}

/** Lifecycle controls for a Trust projection without its raw-client escape hatch. */
export interface TrustCryptoProjection {
  run(): Observable<void>;
  connect(): void;
  disconnect(): void;
  isConnected(): boolean;
  client(): TrustMatrixClient | null;
  schedule(): void;
}

/**
 * The narrow Matrix adapter consumed by Trust.
 *
 * Its interface deliberately exposes only the active, already-started crypto context and
 * active-Account projection primitive. Account connection and crypto-machine startup stay
 * on {@link MatrixClientService} and are impossible through this port.
 */
@Injectable({ providedIn: 'root' })
export class TrustCryptoPort {
  private readonly matrix = inject(MatrixClientService);

  /** Account identity is observable without exposing Matrix Runtime's writable lifecycle. */
  readonly activeAccountId: Signal<string | null> = this.matrix.activeUserId;

  /**
   * Every Account with a live client, for per-Account Trust summaries. Read-only. A
   * soft-logged-out Account has no live client, so it is absent.
   */
  readonly liveAccountIds: Signal<readonly string[]> = this.matrix.accountIds;

  /** Whether an already-started active Account is available. */
  isAvailable(): boolean {
    return this.matrix.isInitialized;
  }

  /** Capture the active Account and its crypto objects once for one Trust operation. */
  active(): ActiveTrustCrypto {
    const client = this.matrix.instance;
    return {
      client: client as TrustMatrixClient,
      crypto: client.getCrypto() ?? null,
    };
  }

  /**
   * One live Account's already-started crypto objects, or null when it has no live client.
   * Read access only: like {@link active}, it cannot start, stop or switch Accounts.
   */
  forAccount(accountId: string): ActiveTrustCrypto | null {
    const client = this.matrix.clientFor(accountId);
    return client
      ? {
          client: client as TrustMatrixClient,
          crypto: client.getCrypto() ?? null,
        }
      : null;
  }

  /** Capture the active Account's ephemeral 4S key holder only when recovery needs it. */
  secretStorageKey(): SecretStorageKeyHolder | null {
    return this.matrix.activeHolder();
  }

  /** Create an active-Account projection without exposing Matrix Runtime lifecycle. */
  project(config: TrustCryptoProjectionConfig): TrustCryptoProjection {
    const projection = projectFromClient({
      id: config.id,
      matrix: this.matrix,
      ...(config.events ? { events: config.events } : {}),
      ...(config.rebuild
        ? {
            rebuild: (client: MatrixClient, context) =>
              config.rebuild?.(client as TrustMatrixClient, context),
          }
        : {}),
      ...(config.bind
        ? {
            bind: (client: MatrixClient) =>
              config.bind?.(client as TrustMatrixClient),
          }
        : {}),
      ...(config.unbind
        ? {
            unbind: (client: MatrixClient) =>
              config.unbind?.(client as TrustMatrixClient),
          }
        : {}),
      ...(config.reset ? { reset: config.reset } : {}),
      ...(config.reprojectOnSwitch === undefined
        ? {}
        : { reprojectOnSwitch: config.reprojectOnSwitch }),
    });
    return {
      run: () => projection.run(),
      connect: () => projection.connect(),
      disconnect: () => projection.disconnect(),
      isConnected: () => projection.isConnected(),
      client: () => projection.client() as TrustMatrixClient | null,
      schedule: () => projection.schedule(),
    };
  }
}
