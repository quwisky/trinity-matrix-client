import { Injectable, inject } from '@angular/core';
import {
  createClient,
  type AuthDict,
  type DeviceAccessTokenResponse,
  type MatrixClient,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  defer,
  finalize,
  from,
  map,
  of,
  switchMap,
  take,
  tap,
  throwError,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  AccountRuntimeService,
  type AccountEstablishmentOutcome,
} from '@trinity/data-access/accounts';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';
import { SessionStorageService } from '@trinity/platform-native';
import {
  UiaCancelledError,
  runPasswordUia,
  type OidcSessionBinding,
  type PasswordPrompt,
  notSignedInError,
  KeyedError,
} from '@trinity/util/matrix';
import {
  OidcClientService,
  type OidcAuthorizationParams,
  type OidcAuthorizationRequest,
  type OidcGrant,
  type OidcGrantContext,
} from './oidc-client.service';
import {
  AccountNotOnServerError,
  ReauthAccountMismatchError,
  UnacceptableAccountError,
} from './account-errors';
import {
  accountEstablishment,
  verifyAccountServer,
  type AuthenticatedSessionResponse,
} from './account-establishment';
import { requestDeadline, signInDeadline } from './request-deadline';
import { AUTHENTICATION_HOMESERVER_DISCOVERY } from './homeserver-discovery.port';
import { NewDeviceGuard, type NewDeviceCheck } from './new-device-guard';
import type { AccountManagement, AccountServerApi } from './account-server-api';
import {
  hasSecureEndpoints,
  lacksAuthMetadata,
  offersNoOAuthSignIn,
  serverApi,
} from './account-server-api-lookup';
import type {
  LinkedSecrets,
  QrSignInCompletion,
} from './qr-sign-in/qr-sign-in-completion.port';
import { QrAccountAlreadyStoredError } from './qr-sign-in/qr-sign-in.model';

export type { AccountEstablishmentOutcome } from '@trinity/data-access/accounts';

/**
 * How a sign-in ended. `new-device-required`: it reused a stored device the server no longer
 * has keys for, so nothing was saved and only a sign-in as a new device can restore the account.
 */
export type SignInOutcome =
  | AccountEstablishmentOutcome
  | { readonly kind: 'new-device-required'; readonly accountId: string };

/**
 * Handles homeserver discovery and authentication exchanges. Successful login methods
 * issue an opaque Account grant to Account Runtime, which owns persistence and startup.
 *
 * Components talk to this service, never to matrix-js-sdk directly. Async APIs are
 * cold Observables.
 */
@Injectable({ providedIn: 'root' })
export class AuthService implements QrSignInCompletion {
  private readonly matrix = inject(MatrixClientService);
  private readonly storage = inject(SessionStorageService);
  private readonly oidc = inject(OidcClientService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly handoff = inject(HostAuthenticationHandoffService);
  private readonly discovery = inject(AUTHENTICATION_HOMESERVER_DISCOVERY);
  private readonly guard = new NewDeviceGuard();

  /**
   * Which login flows the homeserver supports (e.g. 'm.login.password', 'm.login.sso'); none
   * when it answers without any, as an OAuth server may. Errors when it did not answer.
   */
  getSupportedFlows(baseUrl: string): Observable<string[]> {
    return defer(() => from(createClient({ baseUrl }).loginFlows())).pipe(
      requestDeadline(),
      map((res) => res.flows.map((f) => f.type)),
      catchError((error: unknown) =>
        lacksAuthMetadata(error) ? of([]) : throwError(() => error),
      ),
    );
  }

  /**
   * Discover a homeserver's delegated OIDC (MSC2965) provider config, or `null` when it
   * doesn't delegate authentication, which `getAuthMetadata()` reports by throwing. Errors
   * when the homeserver did not answer, or when its provider isn't reached over https, so
   * that neither is taken for "doesn't delegate".
   */
  getDelegatedAuthConfig(
    baseUrl: string,
  ): Observable<ValidatedAuthMetadata | null> {
    return defer(() => from(createClient({ baseUrl }).getAuthMetadata())).pipe(
      requestDeadline(),
      tap((metadata) => {
        if (!hasSecureEndpoints(metadata)) {
          throw new KeyedError(
            'The sign-in provider is not reached over https.',
            'requestFailure.insecureProvider',
          );
        }
      }),
      catchError((error: unknown) =>
        offersNoOAuthSignIn(error) ? of(null) : throwError(() => error),
      ),
    );
  }

  /**
   * Log in with username + password. Every sign-in keeps the other accounts. `deviceId` re-authenticates that EXISTING device
   * (soft-logged-out account) so its crypto store is reused and no re-verification is
   * needed. Re-auth also passes `expectedUserId`: a login that returns anyone else is
   * refused before anything is persisted. `serverName` is the server the person entered,
   * which the returned account may belong to without a well-known lookup.
   *
   * A full Matrix ID on another server is refused before the password is sent to this one.
   */
  loginWithPassword(
    baseUrl: string,
    user: string,
    password: string,
    deviceId?: string,
    expectedUserId?: string,
    serverName?: string,
  ): Observable<SignInOutcome> {
    const confirmed$ = expectedUserId
      ? of(undefined)
      : this.confirmTypedServer(baseUrl, user, serverName);
    return confirmed$.pipe(
      switchMap(() =>
        from(
          createClient({ baseUrl }).loginRequest({
            type: 'm.login.password',
            identifier: { type: 'm.id.user', user: this.localpart(user) },
            password,
            initial_device_display_name: this.handoff.deviceDisplayName(),
            ...(deviceId ? { device_id: deviceId } : {}),
          }),
        ).pipe(signInDeadline()),
      ),
      switchMap((res) =>
        this.establish(baseUrl, res, expectedUserId, deviceId, serverName),
      ),
    );
  }

  /** Build the SSO redirect URL the browser/WebView should navigate to. */
  getSsoUrl(baseUrl: string, redirectUrl: string): string {
    return createClient({ baseUrl }).getSsoLoginUrl(redirectUrl, 'sso');
  }

  /**
   * Complete an SSO/CAS login by exchanging the returned `loginToken` for a session.
   * `deviceId` and `expectedUserId` are set only by re-auth, as for {@link loginWithPassword}.
   */
  completeSsoLogin(
    baseUrl: string,
    loginToken: string,
    deviceId?: string,
    expectedUserId?: string,
  ): Observable<SignInOutcome> {
    return defer(() =>
      from(
        createClient({ baseUrl }).loginRequest({
          type: 'm.login.token',
          token: loginToken,
          initial_device_display_name: this.handoff.deviceDisplayName(),
          ...(deviceId ? { device_id: deviceId } : {}),
        }),
      ),
    ).pipe(
      signInDeadline(),
      switchMap((res) =>
        this.establish(baseUrl, res, expectedUserId, deviceId),
      ),
    );
  }

  /**
   * Build the OIDC ("next-gen auth") authorization URL, plus the PKCE sign-in state the
   * caller must durably stash so a cold-start / off-origin callback can complete the grant.
   */
  buildOidcAuthorizationRequest(
    params: OidcAuthorizationParams,
  ): Observable<OidcAuthorizationRequest> {
    return this.oidc.buildAuthorizationRequest(params);
  }

  /**
   * Forget the cached dynamic-registration client id for a homeserver's issuer so the
   * next login re-registers — called when the provider rejects the id (`invalid_client`),
   * which would otherwise wedge login until app storage is wiped.
   */
  forgetOidcClientId(baseUrl: string, issuer: string): Observable<void> {
    return this.oidc.forgetClientId(baseUrl, issuer);
  }

  /**
   * Complete an OIDC login: exchange the returned `code` for tokens, resolve the account
   * identity, and establish the session. `redirectUri` is the one used to build the
   * request, needed to rebuild the token refresher on restore.
   *
   * `expectedUserId` is set only by re-auth and binds the grant to the account the user
   * asked to reconnect — see {@link rejectMismatchedGrant}.
   */
  completeOidcLogin(
    code: string,
    context: OidcGrantContext,
    expectedUserId: string | null = null,
  ): Observable<SignInOutcome> {
    return this.oidc.completeGrant(code, context).pipe(
      switchMap((grant) => this.rejectMismatchedGrant(grant, expectedUserId)),
      switchMap((grant) =>
        this.establish(
          grant.homeserverUrl,
          {
            user_id: grant.userId,
            device_id: grant.deviceId,
            access_token: grant.accessToken,
            refresh_token: grant.refreshToken,
            accessTokenExpiresAt: grant.accessTokenExpiresAt,
            oidc: grant.oidc,
          },
          expectedUserId,
        ),
      ),
    );
  }

  /** The OAuth client id QR sign-in uses for the device grant. */
  deviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<string> {
    return this.oidc.deviceGrantClientId(metadata, homeserverUrl);
  }

  /** The metadata QR sign-in runs the device grant on, with its endpoints verified. */
  deviceGrantMetadata(
    metadata: ValidatedAuthMetadata,
  ): Observable<ValidatedAuthMetadata> {
    return this.oidc.deviceGrantMetadata(metadata);
  }

  /** Forget the device-grant client id after the provider rejected it. */
  forgetDeviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<void> {
    return this.oidc.forgetDeviceGrantClientId(metadata, homeserverUrl);
  }

  /**
   * Sign in a QR-linked new device with its device-grant tokens, keeping other signed-in
   * accounts. Emits the started client only after `whoami` has succeeded with the new
   * token, so the device exists on the server before the existing device shares secrets.
   * An account this device already stores is refused and left as it was. Any failure or
   * unsubscribe before then undoes the sign-in: a saved account is signed out, tokens that
   * were not saved are revoked.
   */
  completeDeviceGrant(
    tokens: DeviceAccessTokenResponse,
    clientId: string,
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<MatrixClient> {
    return defer(() => {
      const issuedBy = Date.now();
      let binding: OidcSessionBinding = { issuer: metadata.issuer, clientId };
      let device: { userId: string; deviceId: string } | null = null;
      let ready = false;
      let failed = false;
      return from(
        createClient({
          baseUrl: homeserverUrl,
          accessToken: tokens.access_token,
        }).whoami(),
      ).pipe(
        requestDeadline(),
        switchMap((who) => {
          const deviceId = who.device_id;
          if (!deviceId) {
            throw new Error(
              'The provider returned no device for this session.',
            );
          }
          return this.storage.record(who.user_id).pipe(
            take(1),
            switchMap((stored) => {
              if (stored) throw new QrAccountAlreadyStoredError();
              return this.oidc.deviceGrantBinding(metadata, clientId);
            }),
            map((pinned) => {
              binding = pinned;
              return { userId: who.user_id, deviceId };
            }),
          );
        }),
        switchMap(({ userId, deviceId }) => {
          device = { userId, deviceId };
          return this.establish(homeserverUrl, {
            user_id: userId,
            device_id: deviceId,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            ...(tokens.expires_in !== undefined
              ? { accessTokenExpiresAt: issuedBy + tokens.expires_in * 1000 }
              : {}),
            oidc: binding,
          });
        }),
        map((outcome) => {
          const client =
            outcome.kind === 'ready'
              ? this.matrix.clientFor(outcome.accountId)
              : null;
          if (!client) {
            throw new Error(`The QR sign-in did not start (${outcome.kind}).`);
          }
          ready = true;
          return client;
        }),
        tap({ error: () => (failed = true) }),
        finalize(() => {
          if (ready) return;
          const revoke = () =>
            this.oidc
              .revokeTokens(homeserverUrl, binding, {
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
              })
              .subscribe({ error: () => undefined });
          if (!device) {
            revoke();
            return;
          }
          const { userId, deviceId } = device;
          // Finished: only its notifications are still being set up, and the app opens it. It
          // was not stored when this sign-in started, so nothing else made it active.
          if (this.accounts.activeAccountId() === userId) return;
          this.storage
            .recordAfterWrites(userId)
            .pipe(take(1))
            .subscribe({
              next: (record) => {
                // Left saved, the account would refuse the next code as already signed in.
                if (record?.deviceId === deviceId) {
                  this.accounts.signOutAccount(userId).subscribe();
                } else if (!failed) {
                  // `establish` has already handed back a device that failed unsaved.
                  revoke();
                }
              },
              // A failed read proves nothing: keep the session rather than strand a record.
              error: () => undefined,
            });
        }),
      );
    });
  }

  /** Revoke device-grant tokens a cancelled QR sign-in received too late to use. */
  revokeDeviceGrant(
    tokens: DeviceAccessTokenResponse,
    clientId: string,
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<void> {
    return this.oidc.deviceGrantBinding(metadata, clientId).pipe(
      catchError(() =>
        of<OidcSessionBinding>({ issuer: metadata.issuer, clientId }),
      ),
      switchMap((binding) =>
        this.oidc.revokeTokens(homeserverUrl, binding, {
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
        }),
      ),
    );
  }

  /**
   * Import the secrets a QR link shared, cross-sign this device and enable key backup.
   * Emits whether the device ended cross-signed; `false` leaves it to the usual check.
   * Errors are dropped unlogged: they can quote the secrets.
   */
  importLinkedSecrets(
    client: MatrixClient,
    secrets: LinkedSecrets,
  ): Observable<boolean> {
    return defer(async () => {
      const crypto = client.getCrypto();
      const deviceId = client.getDeviceId();
      const userId = client.getUserId();
      if (!crypto?.importSecretsBundle || !deviceId || !userId) return false;
      await crypto.importSecretsBundle(secrets);
      await crypto.crossSignDevice(deviceId);
      // Best effort: backup does not decide whether the device is verified.
      await crypto.checkKeyBackupAndEnable().catch(() => undefined);
      if (!(await crypto.isCrossSigningReady())) return false;
      const status = await crypto.getDeviceVerificationStatus(userId, deviceId);
      return status?.crossSigningVerified === true;
    }).pipe(catchError(() => of(false)));
  }

  /**
   * Refuse a grant that came back as someone other than the account being re-authenticated.
   *
   * A re-auth puts the stored account's device id in the requested scope, and sends no
   * `prompt=login` — so a provider already holding a browser session authorizes with no
   * user interaction at all. On a homeserver where the user has two accounts, "sign in
   * again to reconnect this account" can therefore return the OTHER one, and nothing in
   * the token response identifies who it belongs to (identity comes from `whoami`).
   * Persisting it would file that account under this one's device id, at which point
   * `upsert` sees the device change and reclaims its live crypto store — forcing
   * re-verification of an account the user never touched.
   *
   * The tokens are already live, so hand them back. Detached: revocation reaches the
   * provider with no timeout, and the user needs the explanation now, not after it.
   */
  private rejectMismatchedGrant(
    grant: OidcGrant,
    expectedUserId: string | null,
  ): Observable<OidcGrant> {
    if (!expectedUserId || grant.userId === expectedUserId) {
      return of(grant);
    }
    this.oidc
      .revokeTokens(grant.homeserverUrl, grant.oidc, {
        accessToken: grant.accessToken,
        refreshToken: grant.refreshToken,
      })
      .subscribe({ error: () => undefined });
    return throwError(
      () => new ReauthAccountMismatchError(grant.userId, expectedUserId),
    );
  }

  /**
   * The active account's provider-hosted account management, or `null` when its server
   * does not use OAuth 2.0 (or the provider exposes none).
   */
  getAccountManagement(): Observable<AccountManagement | null> {
    return this.storage.load().pipe(
      switchMap((session) => (session ? serverApi(session.baseUrl) : of(null))),
      map((api) => (api?.kind === 'oauth' ? api.management : null)),
    );
  }

  /**
   * Which account API `accountId`'s server uses, decided by the server's OAuth 2.0
   * metadata rather than by how the account signed in: a password login through MAS's
   * compatibility layer has no `oidc` binding, yet its server serves no legacy account API.
   */
  accountManagementFor(accountId: string): Observable<AccountServerApi> {
    return defer(() => {
      const baseUrl = this.matrix.clientFor(accountId)?.baseUrl;
      return baseUrl
        ? of(baseUrl)
        : this.storage.record(accountId).pipe(map((r) => r?.baseUrl ?? null));
    }).pipe(
      switchMap((baseUrl) =>
        baseUrl ? serverApi(baseUrl) : of({ kind: 'legacy' } as const),
      ),
    );
  }

  /**
   * Change the active account's password. Cold — runs on subscribe. The homeserver
   * requires a user-interactive-auth (UIA) password stage, which we satisfy with the
   * supplied `currentPassword` via {@link runPasswordUia}; a rejected password surfaces
   * as a clear "incorrect password" error rather than a raw UIA failure. Other sessions
   * are kept signed in (`logoutDevices: false`).
   */
  changePassword(
    currentPassword: string,
    newPassword: string,
  ): Observable<void> {
    return defer(() => {
      if (!this.matrix.isInitialized) {
        return throwError(() => notSignedInError());
      }
      const client = this.matrix.instance;
      let provided = false;
      const promptPassword: PasswordPrompt = () => {
        // A second prompt means the server rejected the first — bail rather than loop.
        if (provided) {
          return Promise.resolve(null);
        }
        provided = true;
        return Promise.resolve(currentPassword);
      };
      return from(
        runPasswordUia(
          // The probe sends no `auth` at all: an empty dict is malformed UIA data that
          // ruma-based servers reject with M_BAD_JSON instead of the 401 challenge. The
          // SDK types the dict as required but serialises an undefined one away.
          (auth) =>
            client.setPassword(
              auth ?? (undefined as unknown as AuthDict),
              newPassword,
              false,
            ),
          promptPassword,
          client.getUserId() ?? '',
        ),
      ).pipe(
        map(() => void 0),
        catchError((err) =>
          throwError(() =>
            err instanceof UiaCancelledError
              ? new KeyedError(
                  'Your current password is incorrect.',
                  'settings.account.password.incorrect',
                )
              : err,
          ),
        ),
      );
    });
  }

  /**
   * `requestedDeviceId` is the device id a password or legacy SSO re-auth asked for.
   * A session is handed back on refusal only when it is known to be a NEW device: a
   * re-auth signs back in on a device the user keeps, and signing that out would end it
   * on the server.
   */
  private establish(
    baseUrl: string,
    response: AuthenticatedSessionResponse,
    expectedUserId?: string | null,
    requestedDeviceId?: string,
    enteredServerName?: string,
  ): Observable<SignInOutcome> {
    // Every login method converges here, so this one check covers password, legacy SSO
    // and OIDC re-auth alike.
    if (expectedUserId && response.user_id !== expectedUserId) {
      if (!requestedDeviceId) {
        this.guard.signOutNewDevice(baseUrl, response);
      }
      return throwError(
        () => new ReauthAccountMismatchError(response.user_id, expectedUserId),
      );
    }
    // Without a requested device id, a password or legacy SSO login always gets a new
    // device from the server. OAuth names its device id itself, the stored one on
    // re-auth, so only the stored record can tell (see `confirmNewDevice`).
    const device: NewDeviceCheck = {
      isNew: !requestedDeviceId && !response.oidc,
    };
    return defer(() => {
      const command = accountEstablishment(baseUrl, response, 'upsert');
      return this.guard
        .reauthOfStoredAccount(baseUrl, response.user_id, expectedUserId)
        .pipe(
          switchMap((stored) =>
            stored
              ? of(undefined)
              : verifyAccountServer(
                  baseUrl,
                  response.user_id,
                  this.discovery,
                  enteredServerName,
                ),
          ),
          map(() => command),
        );
    }).pipe(
      catchError((error: unknown) => {
        // Only a sign-in that is not a re-auth is known to hold a new device.
        if (!requestedDeviceId && !expectedUserId) {
          this.guard.signOutNewDevice(baseUrl, response);
        }
        return throwError(() => error);
      }),
      switchMap((command) =>
        this.guard.reusedDeviceHasKeys(baseUrl, response).pipe(
          switchMap((hasKeys) => {
            if (!hasKeys) {
              this.guard.signOutNewDevice(baseUrl, response);
              return of({
                kind: 'new-device-required',
                accountId: response.user_id,
              } as const);
            }
            return this.guard
              .confirmNewDevice(
                baseUrl,
                response,
                requestedDeviceId,
                device,
                expectedUserId,
              )
              .pipe(
                switchMap(() =>
                  this.accounts
                    .establishAuthenticatedAccount(
                      command.grant,
                      command.intent,
                    )
                    .pipe(
                      // A save that throws reports no outcome for the check below.
                      catchError((error: unknown) => {
                        if (device.isNew) {
                          this.guard.signOutUnsavedDevice(baseUrl, response);
                        }
                        return throwError(() => error);
                      }),
                    ),
                ),
              );
          }),
        ),
      ),
      tap((outcome) => {
        // Refused before anything was saved: nothing will ever use this session.
        if (
          device.isNew &&
          (outcome.kind === 'transition-in-progress' ||
            (outcome.kind === 'failed' &&
              (outcome.failure === 'homeserver-mismatch' ||
                outcome.failure === 'account-already-stored' ||
                outcome.failure === 'unprotected-storage-declined')))
        ) {
          this.guard.signOutNewDevice(baseUrl, response);
        } else if (device.isNew && outcome.kind === 'failed') {
          this.guard.signOutUnsavedDevice(baseUrl, response);
        }
      }),
    );
  }

  /** Passes a bare user name, which says nothing about its server. */
  private confirmTypedServer(
    baseUrl: string,
    user: string,
    serverName: string | undefined,
  ): Observable<void> {
    const userId = `@${user.trim().replace(/^@/, '')}`;
    if (!userId.includes(':')) {
      return of(undefined);
    }
    return defer(() =>
      verifyAccountServer(baseUrl, userId, this.discovery, serverName),
    ).pipe(
      catchError((error: unknown) => {
        const elsewhere =
          error instanceof UnacceptableAccountError &&
          error.reason === 'other-server';
        return throwError(() =>
          elsewhere
            ? new AccountNotOnServerError(
                userId,
                serverName ?? new URL(baseUrl).host,
              )
            : error,
        );
      }),
    );
  }

  /** Strip a full MXID down to its localpart for the password identifier. */
  private localpart(user: string): string {
    const trimmed = user.trim().replace(/^@/, '');
    const colon = trimmed.indexOf(':');
    return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
  }
}
