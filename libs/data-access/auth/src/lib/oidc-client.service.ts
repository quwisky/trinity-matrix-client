import { Injectable, inject } from '@angular/core';
import {
  OAuth2,
  OAuth2Error,
  OAuthGrantType,
  createClient,
  type BearerTokenResponse,
  type MatrixClient,
  type OAuthRegistrationRequest,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  defer,
  firstValueFrom,
  from,
  map,
  of,
  switchMap,
  throwError,
} from 'rxjs';
import { DevicePreferenceStorageService } from '@trinity/platform-native';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';
import {
  type AdminGrant,
  KeyedError,
  type OidcSessionBinding,
  verifiedDeviceGrantMetadata,
  verifiedEndpoints,
  type VerifiedEndpoints,
} from '@trinity/util/matrix';
import { SignedInAsOtherError } from './account-errors';
import { checkIssuer, checkSavedEndpoints } from './oidc-issuer-check';
import { OidcRevocation } from './oidc-revocation';
import { requestDeadline, signInDeadline } from './request-deadline';

/** The app's own https page: the `client_uri` where the redirect is not an https page. */
const CLIENT_URI = 'https://trinity.trinityproject.dev';
/**
 * Preferences key prefix for the dynamic-registration client id, cached per homeserver
 * and issuer ({@link clientIdKey}).
 * Versioned: a registration pins the redirect_uris it was created with, so changing the
 * redirect_uri we send strands every id cached under the old shape (the provider then
 * rejects the authorization with a redirect mismatch, which is NOT the `invalid_client`
 * that {@link OidcClientService.forgetClientId} recovers from). Bump on any change to
 * the registered metadata to force a clean re-registration.
 */
const CLIENT_ID_KEY_PREFIX = 'oidc.clientId.v5:';
/**
 * Preferences key prefix for the QR sign-in client id, cached per homeserver and issuer
 * apart from the PKCE client. Versioned like {@link CLIENT_ID_KEY_PREFIX}.
 */
const DEVICE_GRANT_CLIENT_ID_KEY_PREFIX = 'oidc.deviceGrantClientId.v2:';
/** Real client ids are tens of characters; some providers encode the registration in them. */
const MAX_CLIENT_ID_ENTRY_LENGTH = 4_096;

/**
 * Register with the provider, once more if that fails. MAS answers 500 to the loser of two
 * registrations racing to store the same client metadata, and the second try reuses the
 * winner's client; the SDK reports every failed registration the same way.
 */
async function registerClient(
  metadata: ValidatedAuthMetadata,
  request: OAuthRegistrationRequest,
): Promise<string> {
  try {
    return await OAuth2.registerClient(metadata, request);
  } catch (error: unknown) {
    if (
      !(error instanceof Error) ||
      error.message !== OAuth2Error.DynamicRegistrationFailed
    ) {
      throw error;
    }
    return OAuth2.registerClient(metadata, request);
  }
}

/** What platform this build registers as (drives redirect-uri + registration policy). */
export type OidcApplicationType = 'web' | 'native';

/** Inputs for building an OIDC authorization request. */
export interface OidcAuthorizationParams {
  baseUrl: string;
  metadata: ValidatedAuthMetadata;
  redirectUri: string;
  applicationType: OidcApplicationType;
  /** OIDC `prompt` (e.g. `create` for registration); omitted for a normal login. */
  prompt?: string;
  /**
   * Re-authenticate this existing device instead of minting a new one. Set only by the
   * re-auth flow, whose whole purpose is to recover a soft-logged-out account WITHOUT
   * the user having to verify a fresh device again.
   */
  deviceId?: string;
  /** Asks for exactly this instead of the ordinary scope, which names a device. */
  scope?: string;
}

/**
 * The authorization URL to redirect to, plus the PKCE context needed to complete the
 * grant afterwards.
 *
 * The SDK persists nothing, so the caller is the sole custodian of the context: it must
 * be stashed durably (Preferences) and fed back to {@link OidcClientService.completeGrant},
 * which lets a callback complete in a different browsing context (native / Electron) or
 * after a cold-start relaunch.
 */
export interface OidcAuthorizationRequest {
  url: string;
  /** The provider-facing OAuth `state`, echoed on callback and verified against the stash. */
  state: string;
  clientId: string;
  deviceId: string;
  /** SECRET. The PKCE code_verifier; single-use, and never logged. */
  codeVerifier: string;
}

/**
 * The PKCE context recovered from the stash, needed to exchange the code for tokens, plus
 * the callback's `iss`.
 */
export interface OidcGrantContext {
  baseUrl: string;
  redirectUri: string;
  clientId: string;
  deviceId: string;
  codeVerifier: string;
  /** The issuer the sign-in started with. The callback and the metadata must name it. */
  issuer: string;
  /**
   * The endpoints checked before the redirect. The code is redeemed at `tokenEndpoint`,
   * and the homeserver's metadata must still name all of them.
   */
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  /** The callback's RFC 9207 `iss` parameter, when the provider sent one. */
  iss?: string;
}

/** A completed OIDC login: tokens + resolved identity + the provider binding to persist. */
export interface OidcGrant {
  homeserverUrl: string;
  userId: string;
  deviceId: string;
  accessToken: string;
  refreshToken?: string;
  accessTokenExpiresAt?: number;
  oidc: OidcSessionBinding;
}

/** What the provider gave for a code, before anyone knows whose it is. */
interface ExchangedCode {
  readonly token: BearerTokenResponse;
  readonly metadata: ValidatedAuthMetadata;
  readonly endpoints: VerifiedEndpoints;
  readonly expiresAt: number | undefined;
}

type WhoAmI = Awaited<ReturnType<MatrixClient['whoami']>>;

/**
 * Owns the matrix-js-sdk OIDC ("next-gen auth", MSC3861) orchestration: dynamic client
 * registration, building the PKCE authorization URL, and exchanging the returned code
 * for tokens + identity. {@link AuthService} composes this with its Account Runtime
 * establishment command; components never touch it or the SDK directly.
 */
@Injectable({ providedIn: 'root' })
export class OidcClientService {
  private readonly storage = inject(DevicePreferenceStorageService);
  /** Names the client after the host app; Trinity Next keeps its ids in its own storage. */
  private readonly handoff = inject(HostAuthenticationHandoffService);
  private readonly revocation = new OidcRevocation();

  /**
   * Build the authorization URL to redirect to. Registers this client with the provider
   * if needed (cached per homeserver and issuer), generates a PKCE authorization request,
   * and returns the context the callback needs — the SDK keeps none of it, so the caller
   * must stash what comes back.
   */
  buildAuthorizationRequest(
    params: OidcAuthorizationParams,
  ): Observable<OidcAuthorizationRequest> {
    return this.ensureClientId(
      params.baseUrl,
      params.metadata,
      params.applicationType,
      [params.redirectUri],
    ).pipe(
      requestDeadline(),
      switchMap((clientId) => from(this.buildUrl(params, clientId))),
    );
  }

  /**
   * Exchange the authorization `code` for tokens and resolve the account identity.
   *
   * `context` is the stash written when the request was built. The SDK keeps no PKCE
   * verifier, so rebuilding an {@link OAuth2} around the same context is what makes the
   * exchange possible. `baseUrl` is passed because the homeserver is not round-tripped
   * through OAuth state.
   *
   * Token responses carry no user/device id, so identity comes from `whoami`.
   */
  completeGrant(
    code: string,
    context: OidcGrantContext,
  ): Observable<OidcGrant> {
    return this.redeem(
      code,
      context,
      ({ token, metadata, endpoints, expiresAt }, who) => {
        if (!who.device_id) {
          throw new KeyedError(
            'The provider returned no device for this session.',
            'auth.ssoCallback.error.noDevice',
          );
        }
        return {
          homeserverUrl: context.baseUrl,
          userId: who.user_id,
          deviceId: who.device_id,
          accessToken: token.access_token,
          ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
          ...(expiresAt !== undefined
            ? { accessTokenExpiresAt: expiresAt }
            : {}),
          oidc: {
            issuer: metadata.issuer,
            clientId: context.clientId,
            redirectUri: context.redirectUri,
            ...endpoints,
          },
        };
      },
    );
  }

  /**
   * {@link completeGrant} for an admin sign-in, which has no device and must come back as
   * `accountId`.
   */
  completeAdminGrant(
    code: string,
    context: OidcGrantContext,
    accountId: string,
  ): Observable<AdminGrant> {
    return this.redeem(
      code,
      context,
      ({ token, metadata, endpoints, expiresAt }, who) => {
        if (who.user_id !== accountId) {
          throw new SignedInAsOtherError(who.user_id);
        }
        // An ordinary sign-in's token, not one asked for admin rights.
        if (who.device_id) {
          throw new KeyedError(
            'The provider signed in a device instead of granting admin rights.',
            'auth.ssoCallback.admin.failed',
          );
        }
        return {
          accountId,
          homeserverUrl: context.baseUrl,
          accessToken: token.access_token,
          ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
          issuer: metadata.issuer,
          clientId: context.clientId,
          ...endpoints,
        };
      },
    );
  }

  /**
   * Exchange the code, ask whose tokens came back, and make the result with `accept`. The
   * tokens are revoked when any step after the exchange fails, `accept` included.
   */
  private redeem<T>(
    code: string,
    context: OidcGrantContext,
    accept: (exchanged: ExchangedCode, who: WhoAmI) => T,
  ): Observable<T> {
    return defer(() => from(this.exchange(code, context))).pipe(
      switchMap((exchanged) =>
        from(
          createClient({
            baseUrl: context.baseUrl,
            accessToken: exchanged.token.access_token,
          }).whoami(),
        ).pipe(
          signInDeadline(),
          map((who) => accept(exchanged, who)),
          // Live tokens exist and, under MSC3861, the OAuth session IS the Matrix device.
          // The code is spent and the caller has already cleared the stash, so this grant is
          // unrecoverable; without a revocation the provider is left holding a ghost device
          // and a long-lived refresh token nothing will use, one more per retry.
          //
          // DETACHED on purpose. These POSTs go to the provider, not the homeserver that
          // just failed, through the SDK's fetch helper, which sets no AbortSignal or
          // timeout. Gating the error on them would hold the callback page on its spinner
          // (its only exit is the error branch) for a full TCP connect timeout, or forever
          // against a host that black-holes the connection. Nothing consumes the result, so
          // the user gets the real failure now.
          catchError((err: unknown) => {
            void this.giveBack(exchanged, context);
            return throwError(() => err);
          }),
        ),
      ),
    );
  }

  /** Revokes tokens nobody will use. Never fails. */
  private async giveBack(
    {
      token,
      metadata,
      endpoints: { revocationEndpoint },
    }: Omit<ExchangedCode, 'expiresAt'>,
    context: OidcGrantContext,
  ): Promise<void> {
    if (!revocationEndpoint) return;
    await this.revocation
      .revokeGranted(
        { ...metadata, revocation_endpoint: revocationEndpoint },
        context,
        token,
      )
      .catch(() => undefined);
  }

  private async exchange(
    code: string,
    context: OidcGrantContext,
  ): Promise<ExchangedCode> {
    const metadata = await firstValueFrom(
      from(createClient({ baseUrl: context.baseUrl }).getAuthMetadata()).pipe(
        signInDeadline(),
      ),
    );
    // Check that the sign-in response comes from the provider it started with before the
    // code or the verifier is sent anywhere.
    checkIssuer(metadata, context);
    checkSavedEndpoints(metadata, context);
    const verified = await verifiedEndpoints(metadata);
    const endpoints: VerifiedEndpoints = {
      tokenEndpoint: context.tokenEndpoint,
      ...(verified.revocationEndpoint
        ? {
            revocationEndpoint:
              context.revocationEndpoint ?? verified.revocationEndpoint,
          }
        : {}),
    };
    const auth = new OAuth2(
      { ...metadata, token_endpoint: endpoints.tokenEndpoint },
      {
        clientId: context.clientId,
        codeVerifier: context.codeVerifier,
        deviceId: context.deviceId,
      },
    );
    // Stamped BEFORE the POST: `expires_in` is relative to when the provider issued the
    // token, so measuring from after a slow round-trip would over-state the lifetime.
    const requestedAt = Date.now();
    const granted = auth.completeAuthorizationCodeGrant(
      code,
      context.redirectUri,
    );
    const token = await firstValueFrom(
      from(granted).pipe(
        signInDeadline(),
        catchError((err: unknown) => {
          // The wait is over, not the request: its tokens can still come, and nobody holds them.
          void granted.then(
            (late) =>
              this.giveBack({ token: late, metadata, endpoints }, context),
            () => undefined,
          );
          return throwError(() => err);
        }),
      ),
    );
    return {
      token,
      metadata,
      endpoints,
      expiresAt: this.expiresAt(token, requestedAt),
    };
  }

  /**
   * Revoke an account's tokens at the provider's revocation endpoint (RFC 7009), so a
   * sign-out invalidates the OAuth session at the source — not just locally. Best-effort:
   * discovery or a revocation POST failing must never block logout, so errors resolve to
   * void. Complements the CSAPI logout the caller also performs.
   *
   * Revokes at the endpoint pinned at sign-in. A binding saved before endpoints were
   * pinned takes it from the auth metadata of `homeserverUrl` (the account's own
   * `baseUrl`), only while that names the binding's issuer and agrees with the issuer's
   * own document, which must confirm it once it has disagreed.
   */
  revokeTokens(
    homeserverUrl: string,
    binding: OidcSessionBinding,
    tokens: { accessToken?: string; refreshToken?: string },
  ): Observable<void> {
    return defer(() =>
      from(this.revocation.revoke(homeserverUrl, binding, tokens)),
    ).pipe(catchError(() => of(undefined)));
  }

  /**
   * Forget the cached dynamic-registration client id for a homeserver's issuer, so the
   * next login re-registers instead of reusing an id the provider has rejected (e.g.
   * `invalid_client` after the provider pruned or expired the registration).
   */
  forgetClientId(baseUrl: string, issuer: string): Observable<void> {
    return this.storage.remove(clientIdKey(baseUrl, issuer));
  }

  /**
   * The client id QR sign-in uses for the device grant, registered apart from the PKCE
   * client and cached per homeserver and issuer.
   */
  deviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<string> {
    return defer(() =>
      from(this.resolveDeviceGrantClientId(metadata, homeserverUrl)),
    );
  }

  /** Forget the device-grant client id, so the next sign-in registers a new one. */
  forgetDeviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<void> {
    return this.storage.remove(
      clientIdKey(
        homeserverUrl,
        metadata.issuer,
        DEVICE_GRANT_CLIENT_ID_KEY_PREFIX,
      ),
    );
  }

  /**
   * The binding for a device-grant session, pinned to the endpoints the issuer's own
   * document confirms, as for a PKCE sign-in.
   */
  deviceGrantBinding(
    metadata: ValidatedAuthMetadata,
    clientId: string,
  ): Observable<OidcSessionBinding> {
    return defer(() => from(verifiedEndpoints(metadata))).pipe(
      map(({ tokenEndpoint, revocationEndpoint }) => ({
        issuer: metadata.issuer,
        clientId,
        tokenEndpoint,
        ...(revocationEndpoint ? { revocationEndpoint } : {}),
      })),
    );
  }

  /**
   * The metadata the device grant runs on: its token and device endpoints are the ones the
   * issuer's own document confirms, or on the issuer's own origin. Errors otherwise.
   */
  deviceGrantMetadata(
    metadata: ValidatedAuthMetadata,
  ): Observable<ValidatedAuthMetadata> {
    return defer(() => from(verifiedDeviceGrantMetadata(metadata)));
  }

  private async resolveDeviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Promise<string> {
    const key = clientIdKey(
      homeserverUrl,
      metadata.issuer,
      DEVICE_GRANT_CLIENT_ID_KEY_PREFIX,
    );
    const cached = await firstValueFrom(this.storage.get(key));
    if (cached) {
      return cached;
    }
    const clientId = await registerClient(metadata, {
      client_name: this.handoff.deviceDisplayName(),
      client_uri: CLIENT_URI,
      application_type: 'web',
      // The device grant never redirects, but providers require a redirect URI, and
      // Tuwunel accepts only https.
      redirect_uris: [`${CLIENT_URI}/sso-callback`],
      // Tuwunel registers no client without the authorization-code and refresh grants.
      grant_types: [
        OAuthGrantType.AuthorizationCode,
        OAuthGrantType.RefreshToken,
        OAuthGrantType.DeviceAuthorization,
      ],
    });
    await this.storeClientId(key, clientId);
    return clientId;
  }

  /**
   * Resolve the dynamic-registration client id for a homeserver's issuer, registering
   * once and caching it in Preferences so a later launch (or account) reuses it instead
   * of minting a fresh registration each time.
   */
  private ensureClientId(
    baseUrl: string,
    metadata: ValidatedAuthMetadata,
    applicationType: OidcApplicationType,
    redirectUris: string[],
  ): Observable<string> {
    return defer(() =>
      from(
        this.resolveClientId(baseUrl, metadata, applicationType, redirectUris),
      ),
    );
  }

  private async resolveClientId(
    baseUrl: string,
    metadata: ValidatedAuthMetadata,
    applicationType: OidcApplicationType,
    redirectUris: string[],
  ): Promise<string> {
    const key = clientIdKey(baseUrl, metadata.issuer);
    const cached = await firstValueFrom(this.storage.get(key));
    if (cached) {
      return cached;
    }
    // The fields a provider pins a later authorization against (redirect_uris,
    // application_type, client_uri) need a bump of the key prefix when they change.
    const request: OAuthRegistrationRequest = {
      client_name: this.handoff.deviceDisplayName(),
      client_uri: clientUriFor(applicationType, redirectUris[0]),
      application_type: applicationType,
      redirect_uris: redirectUris as OAuthRegistrationRequest['redirect_uris'],
    };
    const clientId = await registerClient(metadata, request);
    await this.storeClientId(key, clientId);
    return clientId;
  }

  /**
   * The server and its provider chose every part of both strings, and nothing removes them
   * again, so an oversized pair must not take the device's storage.
   */
  private async storeClientId(key: string, clientId: string): Promise<void> {
    if (key.length + clientId.length > MAX_CLIENT_ID_ENTRY_LENGTH) {
      throw new Error(
        'The provider answered with a client ID that is too long.',
      );
    }
    await firstValueFrom(this.storage.set(key, clientId));
  }

  private async buildUrl(
    params: OidcAuthorizationParams,
    clientId: string,
  ): Promise<OidcAuthorizationRequest> {
    const auth = new OAuth2(params.metadata, {
      clientId,
      // Omitted for a normal login, where OAuth2 mints one (`?? secureRandomString(10)`).
      ...(params.deviceId ? { deviceId: params.deviceId } : {}),
    });
    // The `state` is ours to mint: the provider echoes it on callback and the stash is
    // keyed on it.
    const state = crypto.randomUUID();
    // 'query' is LOAD-BEARING. The SDK defaults responseMode to 'fragment', but every
    // callback reader here takes query params only (sso-callback.page.ts via queryParamMap,
    // app.component.ts via searchParams), so the default would put the code somewhere
    // nothing looks and hang the login on every platform. Moving to 'fragment' (it keeps
    // the code out of server logs) means teaching both readers to parse a fragment first.
    const url = await auth.generateAuthorizationCodeGrantUrl(
      state,
      params.redirectUri,
      'query',
      params.prompt,
      params.scope,
    );
    return {
      url,
      state,
      clientId,
      deviceId: auth.context.deviceId,
      codeVerifier: auth.context.codeVerifier,
    };
  }

  /**
   * Absolute epoch-ms access-token expiry, measured from `requestedAt` (stamped before
   * the token POST). BearerTokenResponse carries only the relative `expires_in`.
   */
  private expiresAt(
    token: BearerTokenResponse,
    requestedAt: number,
  ): number | undefined {
    return typeof token.expires_in === 'number'
      ? requestedAt + token.expires_in * 1000
      : undefined;
  }
}

/**
 * MSC2966 requires a web client's redirect to be on the `client_uri` host or a subdomain,
 * so a hosted copy registers its own origin. `client_uri` must be https, which rules that
 * out for a copy served over plain http (localhost).
 */
function clientUriFor(
  applicationType: OidcApplicationType,
  redirectUri: string,
): string {
  const { protocol, origin } = new URL(redirectUri);
  return applicationType === 'web' && protocol === 'https:'
    ? origin
    : CLIENT_URI;
}

/**
 * The cache key for a client id. The homeserver is part of it because the homeserver
 * chooses the issuer it names: keyed on the issuer alone, one homeserver could leave a
 * client id that another homeserver's sign-in to the same issuer reuses. A URL has no
 * space, so the first space separates the two.
 */
function clientIdKey(
  baseUrl: string,
  issuer: string,
  prefix = CLIENT_ID_KEY_PREFIX,
): string {
  return `${prefix}${baseUrl} ${issuer}`;
}
