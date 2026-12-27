import { Injectable, inject } from '@angular/core';
import type { UIAuthCallback } from 'matrix-js-sdk';
import {
  decodeRecoveryKey,
  type GeneratedSecretStorageKey,
} from 'matrix-js-sdk/lib/crypto-api';
import type { ServerSideSecretStorage } from 'matrix-js-sdk/lib/secret-storage';
import {
  Observable,
  catchError,
  defer,
  firstValueFrom,
  from,
  map,
  of,
  tap,
  throwError,
} from 'rxjs';
import {
  TrustCryptoPort,
  type TrustCryptoApi,
} from '@trinity/data-access/matrix-client';
import {
  decryptMegolmKeyFile,
  encryptMegolmKeyFile,
  UiaUnsupportedError,
  runPasswordUia,
  type PasswordPrompt,
} from '@trinity/util/matrix';
import { unlockKeyBackup } from './backup-unlock';
import {
  hasStrandedCrossSigning,
  repairStaleCrossSigning,
  signThisDevice,
} from './cross-signing-repair';
import {
  PartialRecoveryResetError,
  ResetWithdrawnError,
  encodedRecoveryKey,
  runRecoveryReset,
} from './recovery-reset';
import {
  TrustOperationError,
  recoverTrustOperation,
  trustOperationFailure,
  type TrustOperation,
} from './trust-operation-error';
import {
  TRUST_PROVIDER_RECOVERY,
  providerActionUrl,
  type TrustBrowserConfirmation,
} from './trust-provider-recovery.port';
import {
  assertNoIdentityElsewhere,
  assertNoRecoveryOnAccount,
  isAnotherKeyDefault,
  keyReplacedError,
  needsNewKeyBackup,
} from './setup-guards';
import { TrustHealthService } from './trust-health.service';
import { TrustDehydrationService } from './trust-dehydration';
import { TrustOwnResetService } from './trust-own-reset';
import { TrustUnfinishedWorkService } from './trust-unfinished-work.service';

export type {
  TrustHealth,
  TrustHealthSnapshot,
  TrustStatus,
} from './trust-health.service';

const CROSS_SIGNING_RESET_ACTION = 'org.matrix.cross_signing_reset';

/** Stages the OAuth provider's own page completes, not the homeserver's fallback page. */
const PROVIDER_RESET_STAGES: readonly string[] = [
  'm.oauth',
  CROSS_SIGNING_RESET_ACTION,
];

const PARTIAL_SETUP_MESSAGE =
  'Encryption setup didn’t finish. Save this recovery key now, because your account may already use it. Then try again to finish setting up key backup.';

const INCOMPLETE_RECOVERY_MESSAGE =
  'That recovery key is correct, but this account’s recovery was never finished and can’t verify this device. Verify this device with another device instead, or reset your identity if you can’t.';

const RESET_NOT_SIGNED_IN_MESSAGE =
  'Nothing was reset: this account is not signed in.';

const SETUP_WITHDRAWN_MESSAGE =
  'Nothing was set up: you switched account while this was open.';

/**
 * Asks for the password of `accountId`, the Account the operation captured when it started
 * (null = cancelled). The prompt must name that Account: it can outlive an Account switch.
 * Nothing has changed while it is open, and its answer is dropped unsent once another Account
 * is on screen, so the prompt should close as cancelled then.
 */
export type AccountPasswordPrompt = (
  accountId: string,
) => Promise<string | null>;

/**
 * The account-level Trust module on top of the lifecycle-free {@link TrustCryptoPort}:
 * bootstraps cross-signing, secret storage (4S) and key backup, exposes readiness as
 * signals, and recovers a fresh device from the recovery key. Wraps `client.getCrypto()`
 * (the CryptoApi) so components never touch matrix-js-sdk directly.
 */
@Injectable({ providedIn: 'root' })
export class TrustService {
  private readonly cryptoPort = inject(TrustCryptoPort);
  private readonly providerRecovery = inject(TRUST_PROVIDER_RECOVERY);
  private readonly healthRuntime = inject(TrustHealthService);
  private readonly dehydration = inject(TrustDehydrationService);
  private readonly ownReset = inject(TrustOwnResetService);
  private readonly unfinishedWork = inject(TrustUnfinishedWorkService);

  /** Atomic Trust state; no caller can observe a status assembled across generations. */
  readonly health = this.healthRuntime.health;
  /** Compatibility projections for the existing Trust surfaces. */
  readonly status = this.healthRuntime.status;
  readonly keyBackupActive = this.healthRuntime.keyBackupActive;
  readonly thisDeviceVerified = this.healthRuntime.thisDeviceVerified;
  readonly canSignUsers = this.healthRuntime.canSignUsers;
  /** Shown where Verify would be while {@link canSignUsers} is false; null while unknown. */
  readonly verifyBlock = this.healthRuntime.verifyBlock;
  /** Verified here, but only the device holding the identity can set up recovery. */
  readonly recoverySetupElsewhere = this.healthRuntime.recoverySetupElsewhere;
  /** The Account on screen, for a surface to notice that it is no longer the one it opened for. */
  readonly activeAccountId = this.cryptoPort.activeAccountId;

  /** Cold Trust-health projection retained by the named session lifetime. */
  runProjection(): Observable<void> {
    return this.healthRuntime.runProjection();
  }

  /** Retry a retained failed health projection without replacing its session owner. */
  retryProjection(): void {
    this.healthRuntime.retryProjection();
  }

  /** Re-evaluate the status signals against the current crypto state. */
  refresh(): Observable<void> {
    return this.healthRuntime.refresh();
  }

  /**
   * First-device setup: create a recovery key, bootstrap cross-signing, secret storage
   * and, when the account has none, a key backup. Emits the encoded recovery key string for
   * the user to save — it is shown once and never persisted. Needs UIA (the user's
   * password) to upload the new device-signing keys.
   *
   * The key is generated randomly (no passphrase), so accounts onboarded here are
   * recovered via {@link recoverWithKey}.
   *
   * Three guards run first, all of which ask the server before trusting this device's view:
   * - {@link assertNoRecoveryOnAccount} refuses an account that already has a 4S key.
   *   It fails open: an unreachable server must not block genuine first-run setup.
   * - {@link assertNoIdentityElsewhere} refuses an account whose cross-signing identity
   *   this device does not hold, because bootstrapping here would replace it. It re-reads
   *   the published identity first, then checks the keys held locally against it. It fails
   *   closed: the upload that follows needs the same server, and a wrong "no identity"
   *   is the destructive answer.
   * - {@link needsNewKeyBackup} keeps a key backup this device can open, and refuses an
   *   account whose backup it cannot open. It fails closed too.
   *
   * When this device holds an identity the server never received (a first setup cancelled
   * or failed before its upload), setup creates and uploads new keys rather than storing
   * the unpublished ones in secret storage.
   */
  setUp(promptPassword: AccountPasswordPrompt): Observable<string> {
    return defer(() =>
      from(
        this.unfinishedWork.during(async (): Promise<string> => {
          // Captured once: the server read and the key generation below are both awaits,
          // and an account switch mid-flight must not retarget the UIA user id onto a
          // different account (or find no client at all, once the old one signed out).
          const context = this.cryptoPort.active();
          const client = context.client;
          const crypto = this.requireCrypto('setup', context.crypto);
          const userId = client.getUserId() ?? '';
          // Per-account and cleared with the account: after sign-out the key is forgotten,
          // so a retry is refused as stale-state unless the first try's pointer never landed.
          const holder = this.cryptoPort.secretStorageKey();
          const unfinished = holder?.unfinishedSetupKey ?? null;
          const found = await assertNoRecoveryOnAccount(
            client,
            unfinished?.privateKey,
          ).catch((err: unknown) => {
            if (
              err instanceof TrustOperationError &&
              err.kind === 'invalid-secret'
            ) {
              holder?.holdUnfinishedSetupKey(null);
            }
            throw err;
          });
          const identity = await assertNoIdentityElsewhere(client, crypto);
          const setupNewKeyBackup = await needsNewKeyBackup(client, crypto);
          const recoveryKey: GeneratedSecretStorageKey = unfinished
            ? {
                ...unfinished,
                privateKey: new Uint8Array(unfinished.privateKey),
              }
            : await crypto.createRecoveryKeyFromPassphrase();
          if (typeof found === 'object' && !holder?.released) {
            // The first try's pointer landed but its cache step may not have, and with the
            // default key in place the SDK stores secrets only through this callback cache.
            holder?.set(found.ownKeyId, recoveryKey.privateKey);
          }
          // Nothing is uploaded until this prompt is answered, so stopping is free: it is
          // not shown once another Account is on screen, and a password typed over that
          // Account's screen is dropped unsent.
          const requireOnScreen = (): void => {
            if (userId !== this.cryptoPort.activeAccountId()) {
              throw new TrustOperationError(
                'setup',
                'stale-state',
                'none',
                SETUP_WITHDRAWN_MESSAGE,
                'trust.setupWithdrawn',
              );
            }
          };
          // With the identity already here, bootstrapping could only try to read the copy
          // secret storage still lists, which nothing may open any more.
          if (identity !== 'held') {
            await crypto.bootstrapCrossSigning({
              authUploadDeviceSigningKeys: this.passwordUia(async () => {
                requireOnScreen();
                const password = await promptPassword(userId);
                requireOnScreen();
                return password;
              }, userId),
              // Keys this device made and never uploaded: bootstrapping without this does
              // nothing, so the 4S set up next would hold keys no server has. The server has
              // no identity, so new keys replace nothing.
              ...(identity === 'unpublished' && { setupNewCrossSigning: true }),
            });
          }
          await signThisDevice(client, crypto);
          try {
            // On a retry the SDK finds the default key the first try wrote and does not
            // call createSecretStorageKey; it only stores what is missing and the backup.
            await crypto.bootstrapSecretStorage({
              setupNewKeyBackup,
              createSecretStorageKey: async () => recoveryKey,
            });
          } catch (cause) {
            // The SDK makes the key the account default before the backup, its last and
            // most failure-prone step, so the key may be in use: the user must see it.
            // Unless the guard could not read the pointer and this device now sees another
            // key as the default: then showing this one would mislead.
            const mayBeInUse =
              found !== 'unreadable' ||
              !(await isAnotherKeyDefault(client, recoveryKey.privateKey));
            await this.healthRuntime.reconcile();
            if (!mayBeInUse) {
              if (unfinished) {
                // The key shown earlier is provably not the account's.
                holder?.holdUnfinishedSetupKey(null);
                throw keyReplacedError();
              }
              throw cause;
            }
            holder?.holdUnfinishedSetupKey(recoveryKey);
            throw new TrustOperationError(
              'setup',
              'partial-update',
              'retry',
              PARTIAL_SETUP_MESSAGE,
              'trust.partialSetup',
              true,
              encodedRecoveryKey(recoveryKey),
            );
          }
          holder?.holdUnfinishedSetupKey(null);
          void this.dehydration.start(client, 'new-key');
          await this.healthRuntime.reconcile();
          return encodedRecoveryKey(recoveryKey);
        }),
      ),
    ).pipe(recoverTrustOperation('setup'));
  }

  /**
   * Last resort: throw the account's encryption identity away and build a new one, for
   * someone who has lost their recovery key and has no other verified device.
   *
   * Emits the new recovery key, exactly as {@link setUp} does, so the same shown-once
   * display can present it. **This destroys data and cannot be undone** — see
   * {@link runRecoveryReset}, which says why a refused reset is free.
   *
   * `accountId` is the Account whose screen asked. The reset is refused unless that
   * Account is still the one on screen, when it starts and around its prompts,
   * so no caller can reset an Account the user is not looking at.
   */
  resetRecovery(
    accountId: string,
    promptPassword: AccountPasswordPrompt,
    confirmInBrowser: TrustBrowserConfirmation,
  ): Observable<string> {
    return defer(() => {
      const stillRequested = (): boolean =>
        accountId === this.cryptoPort.activeAccountId();
      // Captured once: the reset spans several awaits, and an account switch mid-flight
      // must not retarget it onto a different account.
      if (!stillRequested()) {
        throw new ResetWithdrawnError();
      }
      const context = this.cryptoPort.forAccount(accountId);
      if (!context) {
        // On screen but without a live client (soft-logged-out): no switch happened.
        throw new TrustOperationError(
          'reset-recovery',
          'not-ready',
          'none',
          RESET_NOT_SIGNED_IN_MESSAGE,
          'trust.resetNotSignedIn',
        );
      }
      const client = context.client;
      return from(
        this.unfinishedWork.during(async () => {
          const verifiedKeys = await this.ownReset.verifiedKeys(client);
          return runRecoveryReset(
            {
              crypto: this.requireCrypto('reset-recovery', context.crypto),
              client,
              userId: accountId,
              stillRequested,
              onPublished: async () => {
                await this.dehydration.oweNewKey(client);
                await this.ownReset.record(client, verifiedKeys);
              },
              refreshStatus: () => this.healthRuntime.reconcile(),
            },
            () => promptPassword(accountId),
            async ({ stage, session, pending }) => {
              const url = PROVIDER_RESET_STAGES.includes(stage)
                ? await firstValueFrom(this.providerResetLink(accountId))
                : client.getFallbackAuthUrl(stage, session);
              if (!url) throw new UiaUnsupportedError();
              return confirmInBrowser({ url, pending });
            },
          );
        }),
      ).pipe(tap(() => void this.dehydration.start(client, 'new-key')));
    }).pipe(
      catchError((cause: unknown) =>
        throwError(() =>
          cause instanceof ResetWithdrawnError
            ? new TrustOperationError(
                'reset-recovery',
                'stale-state',
                'none',
                cause.message,
                'trust.resetWithdrawn',
              )
            : trustOperationFailure(
                'reset-recovery',
                cause,
                cause instanceof PartialRecoveryResetError,
              ),
        ),
      ),
    );
  }

  /**
   * Provider-hosted cross-signing reset link, for a reset the provider has to approve. The
   * provider is read for the Account on screen, so the link is null unless `accountId`,
   * the Account being reset, is that Account before and after the read.
   */
  providerResetLink(accountId: string): Observable<string | null> {
    const onScreen = (): boolean =>
      accountId === this.cryptoPort.activeAccountId();
    return defer(() =>
      onScreen() ? this.providerRecovery.accountManagement() : of(null),
    ).pipe(
      map((management) =>
        management && onScreen()
          ? providerActionUrl(management, [CROSS_SIGNING_RESET_ACTION])
          : null,
      ),
      catchError(() => of(null)),
    );
  }

  /** Unlock this device from the account's recovery key. */
  recoverWithKey(recoveryKey: string): Observable<void> {
    return this.recover(recoveryKey);
  }

  /**
   * Export this device's Megolm room keys as a passphrase-encrypted file, in the
   * interoperable Matrix key-export format (the same `.txt` Element reads/writes). A safety
   * net independent of the server key backup.
   */
  exportRoomKeys(passphrase: string): Observable<string> {
    return defer(() =>
      from(
        (async (): Promise<string> => {
          const json =
            await this.requireCrypto('export-keys').exportRoomKeysAsJson();
          return encryptMegolmKeyFile(json, passphrase);
        })(),
      ),
    ).pipe(recoverTrustOperation('export-keys'));
  }

  /**
   * Import Megolm room keys from a passphrase-encrypted export file. A wrong passphrase (or
   * a corrupted file) surfaces as an error rather than importing nothing.
   */
  importRoomKeys(armored: string, passphrase: string): Observable<void> {
    return defer(() =>
      from(
        (async (): Promise<void> => {
          // Resolved before the decrypt, which is long enough to span an account
          // switch: these keys belong to the account the import was started on.
          const crypto = this.requireCrypto('import-keys');
          let json: string;
          try {
            json = await decryptMegolmKeyFile(armored, passphrase);
          } catch {
            throw new TrustOperationError(
              'import-keys',
              'invalid-secret',
              'reenter-secret',
              'The key export or its passphrase could not be verified.',
              'trust.keyExportUnverified',
            );
          }
          await crypto.importRoomKeysAsJson(json);
        })(),
      ),
    ).pipe(recoverTrustOperation('import-keys'));
  }

  /**
   * Recovery body: decode the recovery key,
   * verify it against the stored key info, cache it for the SDK callbacks, import
   * cross-signing from 4S so this device becomes trusted, and open the key backup.
   * History decrypts lazily from the backup once enabled, so the (potentially
   * huge) bulk `restoreKeyBackup()` is intentionally skipped.
   */
  private recover(recoveryKey: string): Observable<void> {
    return defer(() =>
      from(
        (async (): Promise<void> => {
          const context = this.cryptoPort.active();
          const crypto = this.requireCrypto('recover', context.crypto);
          // Capture the account's 4S holder up front so a mid-recovery account switch
          // can't retarget the cached key onto a different account's holder.
          const holder = this.cryptoPort.secretStorageKey();
          const client = context.client;
          const secretStorage = client.secretStorage;
          const keyId = await secretStorage.getDefaultKeyId();
          const tuple = keyId ? await secretStorage.getKey(keyId) : null;
          if (!keyId || !tuple) {
            throw new TrustOperationError(
              'recover',
              'recovery-not-configured',
              'verify-another-device',
              'No recovery key is set up on this account.',
              'trust.noRecoveryKey',
            );
          }
          const keyInfo = tuple[1];
          const privateKey = this.decode(recoveryKey);
          if (!(await secretStorage.checkKey(privateKey, keyInfo))) {
            privateKey.fill(0);
            throw new TrustOperationError(
              'recover',
              'invalid-secret',
              'reenter-secret',
              'That recovery key is incorrect.',
              'trust.recoveryKeyIncorrect',
            );
          }
          // With the keys neither here nor in 4S (a setup or reset that stopped after
          // writing the default key), bootstrapCrossSigning creates new ones and uploads
          // them over the account's identity. Checked before the key is cached, so a
          // refusal leaves nothing to clear.
          const { privateKeysInSecretStorage, privateKeysCachedLocally: held } =
            await crypto.getCrossSigningStatus().catch((error: unknown) => {
              privateKey.fill(0);
              throw error;
            });
          if (
            !privateKeysInSecretStorage &&
            !(held.masterKey && held.selfSigningKey && held.userSigningKey)
          ) {
            privateKey.fill(0);
            throw new TrustOperationError(
              'recover',
              'recovery-not-configured',
              'verify-another-device',
              INCOMPLETE_RECOVERY_MESSAGE,
              'trust.incompleteRecovery',
            );
          }

          holder?.set(keyId, privateKey);
          // Pulls the cross-signing private keys out of 4S and trusts this device;
          // no UIA, since the keys already exist server-side.
          await crypto.bootstrapCrossSigning({});

          // ...unless the olm machine already holds privates, in which case that call does
          // nothing, including when they are ones a reset rotated and never published (see
          // repairStaleCrossSigning). Unlocking 4S is when that is both detectable and
          // fixable, so repair it here rather than leave the device at needs-recovery forever.
          await this.repairStrandedIdentity(
            crypto,
            secretStorage,
            client.getDeviceId(),
          );
          await signThisDevice(client, crypto);

          const stillLocked = await unlockKeyBackup(client, crypto);
          // Rehydrates: picks up the keys sent while no device was signed in.
          void this.dehydration.start(client, 'unlocked');
          await this.healthRuntime.reconcile();
          if (stillLocked) throw stillLocked;
        })(),
      ),
    ).pipe(recoverTrustOperation('recover'));
  }

  /**
   * Evict cross-signing privates stranded by an interrupted reset, when that is what this
   * device is actually holding — see {@link hasStrandedCrossSigning} for why the check is
   * narrower than "cross-signing isn't ready".
   *
   * The repair is optional in a way the recovery around it is not. It sits after
   * `bootstrapCrossSigning`, which may already have trusted this device, and it can fail
   * for reasons that say nothing about the user's key: `exportSecretsBundle` /
   * `importSecretsBundle` are optional on `CryptoApi`, the bundle shape is probed at
   * runtime, and the WASM crate refuses to export unless all three privates are present.
   * A user who typed the CORRECT key must not be shown a raw SDK error over a device that
   * is in fact trusted, so a failure recomputes the status first and is re-raised only when
   * the device really is still untrusted.
   */
  private async repairStrandedIdentity(
    crypto: TrustCryptoApi,
    storage: ServerSideSecretStorage,
    deviceId: string | null,
  ): Promise<void> {
    if (!(await hasStrandedCrossSigning(crypto))) {
      return;
    }
    try {
      await repairStaleCrossSigning(crypto, storage, deviceId);
    } catch (err) {
      await this.healthRuntime.reconcile();
      if (this.health().current?.thisDeviceVerified !== true) {
        throw err;
      }
    }
  }

  /**
   * UIA callback for uploading new device-signing keys, via the shared password-UIA loop.
   * `userId` is passed in rather than read here: the callback is built after several
   * awaits, so the account it authenticates as must be the one the caller captured.
   */
  private passwordUia(
    promptPassword: PasswordPrompt,
    userId: string,
  ): UIAuthCallback<void> {
    return (makeRequest) => runPasswordUia(makeRequest, promptPassword, userId);
  }

  private requireCrypto(
    operation: TrustOperation,
    crypto = this.cryptoPort.active().crypto,
  ): TrustCryptoApi {
    if (!crypto) {
      throw new TrustOperationError(
        operation,
        'not-ready',
        'retry',
        'Trust is not ready for this account yet.',
        'trust.notReady',
      );
    }
    return crypto;
  }

  private decode(recoveryKey: string): Uint8Array<ArrayBuffer> {
    try {
      return decodeRecoveryKey(recoveryKey.trim());
    } catch {
      throw new TrustOperationError(
        'recover',
        'invalid-secret',
        'reenter-secret',
        'That does not look like a valid recovery key.',
        'trust.recoveryKeyInvalid',
      );
    }
  }
}
