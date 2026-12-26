import { inject } from '@angular/core';
import { createClient } from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  defaultIfEmpty,
  defer,
  delayWhen,
  finalize,
  from,
  map,
  of,
  retry,
  switchMap,
  take,
  tap,
  throwError,
  timeout,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
  UnprotectedStorageGate,
} from '@trinity/data-access/accounts';
import {
  SessionStorageService,
  sameHomeserver,
} from '@trinity/platform-native';
import { OidcClientService } from './oidc-client.service';
import type { AuthenticatedSessionResponse } from './account-establishment';
import {
  NEW_DEVICE_SIGN_IN,
  NewDeviceSignInCancelledError,
  UnprotectedStorageDeclinedError,
} from './new-device-sign-in.port';

/** One attempt at the device-key check; a hung answer must not hold up the sign-in. */
const DEVICE_KEYS_CHECK_TIMEOUT_MS = 10_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a `/keys/query` answer lists the device; throws on one that is not an answer. */
function listsDeviceKeys(
  body: unknown,
  userId: string,
  deviceId: string,
): boolean {
  const users = isObject(body) ? body['device_keys'] : undefined;
  const devices = isObject(users) ? users[userId] : undefined;
  if (!isObject(devices)) throw new Error('Malformed device keys.');
  const keys = devices[deviceId];
  if (keys !== undefined && !isObject(keys)) {
    throw new Error('Malformed device keys.');
  }
  return keys !== undefined;
}

/** Whether a sign-in's session is known to be a new device (see `confirmNewDevice`). */
export interface NewDeviceCheck {
  isNew: boolean;
}

/**
 * New-device protection for {@link AuthService}, which owns this instance: whether a
 * just-issued session is kept, and the sign-out that hands back one that is not.
 */
export class NewDeviceGuard {
  private readonly matrix = inject(MatrixClientService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly storage = inject(SessionStorageService);
  private readonly oidc = inject(OidcClientService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly newDeviceSignIn = inject(NEW_DEVICE_SIGN_IN);
  private readonly unprotectedStorage = inject(UnprotectedStorageGate);

  /**
   * Sign a new device out unless a record saved for it will restore it on the next launch:
   * a retry of the sign-in would create another device. Detached and best-effort.
   */
  signOutUnsavedDevice(
    baseUrl: string,
    response: AuthenticatedSessionResponse,
  ): void {
    this.storage
      .record(response.user_id)
      .pipe(take(1))
      .subscribe({
        next: (record) => {
          if (record?.deviceId !== response.device_id) {
            this.signOutNewDevice(baseUrl, response);
          }
        },
        // A failed read proves nothing: keep the session rather than strand a saved record.
        error: () => undefined,
      });
  }

  /**
   * Whether this re-auth is for an account saved through this same homeserver. That
   * record's server was accepted when it was saved, and saving refuses another server.
   */
  reauthOfStoredAccount(
    baseUrl: string,
    userId: string,
    expectedUserId: string | null | undefined,
  ): Observable<boolean> {
    if (!expectedUserId) {
      return of(false);
    }
    return this.storage.record(userId).pipe(
      map((record) => !!record && sameHomeserver(record.baseUrl, baseUrl)),
      catchError(() => of(false)),
    );
  }

  /**
   * False when this sign-in reused the stored device and the server no longer has its keys.
   * A session ended at the provider deletes the device and its keys; signing in with the same
   * id restores only a bare device, and the crypto SDK never publishes keys twice, so that
   * device could never be used. Asked before anything is saved or any client is touched.
   * A sign-in on any other device has nothing to check.
   */
  reusedDeviceHasKeys(
    baseUrl: string,
    response: AuthenticatedSessionResponse,
  ): Observable<boolean> {
    return this.storage.record(response.user_id).pipe(
      // An unreadable record fails the sign-in in `confirmNewDevice`, which hands its session back.
      catchError(() => of(null)),
      switchMap((record) =>
        record?.deviceId === response.device_id &&
        sameHomeserver(record.baseUrl, baseUrl)
          ? defer(() =>
              createClient({
                baseUrl,
                accessToken: response.access_token,
              }).downloadKeysForUsers([response.user_id]),
            ).pipe(
              map((body) =>
                listsDeviceKeys(body, response.user_id, response.device_id),
              ),
              timeout(DEVICE_KEYS_CHECK_TIMEOUT_MS),
              retry(1),
              // shortcut: a deleted device plus a failed check gives a keyless device until the
              // next re-auth; a guess must never clear a store, so re-check at startup if seen.
              catchError(() => of(true)),
            )
          : of(true),
      ),
    );
  }

  /**
   * With every room key backed up only the mention history is at stake. A count that can't be
   * read asks too, since this sign-in deletes whatever is there. A re-auth's page has already
   * said so.
   */
  private confirmMentionHistoryLoss(
    userId: string,
    expectedUserId: string | null | undefined,
  ): Observable<boolean> {
    return expectedUserId
      ? of(true)
      : this.lifecycle.hasMentionHistory(userId, true).pipe(
          switchMap((hasHistory) =>
            hasHistory
              ? this.newDeviceSignIn.confirm({
                  userId,
                  roomKeysBackedUp: true,
                })
              : of(true),
          ),
        );
  }

  /**
   * A sign-in without the stored device id gets a new device, and persisting it deletes
   * the stored device's crypto store (`SessionStorageService` upsert). Unless key backup
   * holds every room key, ask first, while the stored account's client can still answer.
   * Then, on a host whose keychain cannot be used, ask whether to store it unprotected.
   * Whenever the sign-in does not go ahead (cancel, a failed check, or a subscriber that
   * leaves mid-dialog), sign the new device out again and leave the stored account as it was.
   * Only a session in `device.isNew` is signed out: never one on a requested or stored
   * device id, nor an OAuth session whose stored record could not be read.
   */
  confirmNewDevice(
    baseUrl: string,
    response: AuthenticatedSessionResponse,
    requestedDeviceId: string | undefined,
    device: NewDeviceCheck,
    expectedUserId: string | null | undefined,
  ): Observable<void> {
    const userId = response.user_id;
    let proceeded = false;
    return this.storage.record(userId).pipe(
      tap((record) => {
        device.isNew =
          !requestedDeviceId && record?.deviceId !== response.device_id;
      }),
      // After `isNew`, so leaving during the wait signs a new device out. Before the question,
      // so a stored account that was still starting can say what its backup holds.
      delayWhen(() => this.accounts.whenRestored()),
      switchMap((record) =>
        // A stored account on another server is not replaced: saving refuses the sign-in.
        !record ||
        record.deviceId === response.device_id ||
        !sameHomeserver(record.baseUrl, baseUrl)
          ? of(true)
          : this.matrix.roomKeysBackedUp(userId).pipe(
              switchMap((backedUp) =>
                backedUp
                  ? this.confirmMentionHistoryLoss(userId, expectedUserId)
                  : this.newDeviceSignIn.confirm({
                      userId,
                      roomKeysBackedUp: backedUp,
                    }),
              ),
            ),
      ),
      defaultIfEmpty(false),
      switchMap((proceed) =>
        proceed
          ? // Asked here too, not only by Account Runtime, so this session is handed back
            // whenever the question ends without a yes: declined, unanswered or unreadable.
            this.unprotectedStorage.allowed().pipe(
              take(1),
              switchMap((allowed) => {
                proceeded = allowed;
                return allowed
                  ? of(void 0)
                  : throwError(() => new UnprotectedStorageDeclinedError());
              }),
            )
          : throwError(() => new NewDeviceSignInCancelledError(userId)),
      ),
      finalize(() => {
        if (!proceeded && device.isNew) {
          this.signOutNewDevice(baseUrl, response);
        }
      }),
    );
  }

  /**
   * Hand back a session this sign-in created but will not use. Detached and best-effort: a
   * failure leaves the session live at the server, unknown to this device.
   */
  signOutNewDevice(
    baseUrl: string,
    response: AuthenticatedSessionResponse,
  ): void {
    const signOut: Observable<unknown> = response.oidc
      ? this.oidc.revokeTokens(baseUrl, response.oidc, {
          accessToken: response.access_token,
          refreshToken: response.refresh_token,
        })
      : defer(() =>
          from(
            createClient({
              baseUrl,
              accessToken: response.access_token,
            }).logout(true),
          ),
        );
    signOut.subscribe({ error: () => undefined });
  }
}
