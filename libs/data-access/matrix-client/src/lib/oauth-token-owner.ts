import { inject } from '@angular/core';
import {
  MatrixClient,
  isValidAuthMetadata,
  type AccessTokens,
  type ICreateClientOpts,
} from 'matrix-js-sdk';
import { Observable, Subject, firstValueFrom, timeout } from 'rxjs';
import {
  NATIVE_REFRESH_MARKER,
  NativeTokenBridge,
  SessionStorageService,
} from '@trinity/platform-native';
import {
  MatrixSession,
  type OidcSessionBinding,
  verifiedEndpoints,
} from '@trinity/util/matrix';
import { isRecord } from './account-start-failure';

/** Where matrix-js-sdk discovers an OAuth account's provider (`MatrixClient.getAuthMetadata`). */
const AUTH_METADATA_PATH = '/_matrix/client/v1/auth_metadata';

/**
 * How long a refresh waits for storage's copy of a pair native code already saved. Every
 * authenticated request queues behind the refresh, and the copy is not the authority.
 */
const NATIVE_TOKEN_COPY_TIMEOUT_MS = 3_000;

/** Whether an endpoint names the same URL once parsed; anything unparseable does not. */
function sameEndpoint(a: unknown, b: string): boolean {
  try {
    return typeof a === 'string' && new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

/**
 * Which client a set of token options is for: one this service started (whose refreshes
 * move the account's tracked pair while it owns it) or a detached one (persist only).
 */
export type TokenRefreshOwner =
  | { readonly kind: 'started'; readonly client: () => MatrixClient | null }
  | { readonly kind: 'detached' };

/** An access token the SDK refreshed for one account, published after storage accepted it. */
export interface AccessTokenRotation {
  readonly userId: string;
  readonly accessToken: string;
}

/**
 * Owns the OAuth accounts' tokens: the pair each client was last seen with, the options
 * that let matrix-js-sdk refresh and persist it, and the pin on the provider's endpoints.
 */
export class OAuthTokenOwner {
  private readonly storage = inject(SessionStorageService);
  private readonly nativeTokens = inject(NativeTokenBridge);

  private readonly _accessTokenRotations = new Subject<AccessTokenRotation>();
  /**
   * Access tokens the SDK refreshed (OAuth sessions only), each published once storage has
   * accepted the new pair, and only while the refreshing client is still the account's live
   * or starting client. Never replays; the push handoff rewrites its copy from it.
   */
  readonly accessTokenRotations: Observable<AccessTokenRotation> =
    this._accessTokenRotations.asObservable();

  /**
   * The access token Trinity last saw each OAuth account's client start with or persist,
   * with its expiry (epoch ms) when the server gave one, and whether the sign-in has a
   * refresh token. Moved to each refreshed pair once storage accepted it, before the
   * rotation is published. Read through {@link accessTokenExpiry}.
   *
   * `client` is the start the entry belongs to. Only that client's refreshes move it and
   * only its teardown drops it: a refresh from a replaced or torn-down client, or a
   * teardown racing another start for the account, leaves it alone.
   */
  private readonly oauthTokens = new Map<
    string,
    {
      readonly client: MatrixClient;
      readonly accessToken: string;
      readonly expiresAt: number | undefined;
      readonly refreshable: boolean;
    }
  >();

  /** Start tracking the pair an OAuth account's client starts with. */
  track(session: MatrixSession, client: MatrixClient): void {
    if (session.oidc) {
      this.oauthTokens.set(session.userId, {
        client,
        accessToken: session.accessToken,
        expiresAt: session.accessTokenExpiresAt,
        refreshable: !!session.refreshToken,
      });
    }
  }

  /** Whether a pair is tracked for the account: it signed in through OAuth. */
  isOAuth(userId: string): boolean {
    return this.oauthTokens.has(userId);
  }

  /** Whether the account's tracked sign-in has a refresh token, here or in native code. */
  refreshable(userId: string): boolean {
    return this.oauthTokens.get(userId)?.refreshable === true;
  }

  /**
   * When `accessToken` stops working (epoch ms), if it is the token Trinity last saw this
   * account's client start with or persist and the server gave it a lifetime. Undefined
   * for password and SSO tokens, a token without `expires_in`, and a token the client has
   * already replaced, so an expiry never travels with the wrong token.
   */
  accessTokenExpiry(userId: string, accessToken: string): number | undefined {
    const held = this.oauthTokens.get(userId);
    return held?.accessToken === accessToken ? held.expiresAt : undefined;
  }

  /** Hands a marked session's token exchanges to native, with the expiry it knows. */
  bindNativeTokens(client: MatrixClient, session: MatrixSession): void {
    if (session.refreshToken !== NATIVE_REFRESH_MARKER) {
      return;
    }
    client.http.opts.tokenHost = this.nativeTokens.host(session);
    const expiresAt = session.accessTokenExpiresAt;
    void client.http.adoptOAuthTokens({
      accessToken: session.accessToken,
      expiry: expiresAt === undefined ? undefined : new Date(expiresAt),
    });
  }

  /**
   * What lets matrix-js-sdk own an OAuth-native session's tokens: it refreshes them on
   * a 401 or near expiry, and `logout()` revokes them at the provider instead of calling
   * `POST /logout`. Without `oauthClientId` the SDK does not refresh at all, and the first
   * 401 ends the session.
   *
   * `onTokenRefresh` persists for THIS account only and returns the write: the SDK awaits
   * it before adopting the new pair, so a failed write fails the refresh and the old
   * tokens stay in memory.
   *
   * The write is a compare-and-swap on the sign-in the session came from (its
   * {@link MatrixSession.lineage}): storage applies it only while the account's record still
   * holds that sign-in. So a retired, rolled-back, stopped or removed client still saves the
   * pair it rotated while its sign-in is the stored one (with refresh-token rotation those
   * are the only valid next tokens), and a client a new sign-in replaced never writes over
   * the new session.
   *
   * A `started` client's refresh then moves the tracked pair and publishes the rotation,
   * only while that client still owns the tracked pair (it is live or starting). A
   * `detached` client is never the live client, so its refresh is only persisted.
   *
   * Under {@link NATIVE_REFRESH_MARKER} native code already saved the pair, so a phone that
   * locked during the refresh fails only this copy, and the refreshed token is still used.
   */
  tokenOptions(
    session: MatrixSession,
    owner: TokenRefreshOwner,
  ): Pick<
    ICreateClientOpts,
    'refreshToken' | 'oauthClientId' | 'onTokenRefresh' | 'fetchFn'
  > {
    return {
      ...(session.refreshToken ? { refreshToken: session.refreshToken } : {}),
      ...(session.oidc
        ? {
            oauthClientId: session.oidc.clientId,
            fetchFn: this.pinnedProviderFetch(session, session.oidc),
            onTokenRefresh: (tokens: AccessTokens): Promise<void> =>
              this.saveRefreshedTokens(session, tokens).then(() => {
                if (owner.kind === 'detached') {
                  return;
                }
                // Checked after the write: the client may have been replaced meanwhile.
                const client = owner.client();
                const tracked = this.oauthTokens.get(session.userId);
                if (!client || tracked?.client !== client) {
                  return;
                }
                // Before publishing, so a reader of the rotation finds the new expiry.
                this.oauthTokens.set(session.userId, {
                  ...tracked,
                  accessToken: tokens.accessToken,
                  expiresAt: tokens.expiry?.getTime(),
                });
                this._accessTokenRotations.next({
                  userId: session.userId,
                  accessToken: tokens.accessToken,
                });
              }),
          }
        : {}),
    };
  }

  private saveRefreshedTokens(
    session: MatrixSession,
    tokens: AccessTokens,
  ): Promise<void> {
    const native = session.refreshToken === NATIVE_REFRESH_MARKER;
    const write = this.storage.updateTokens(
      session.userId,
      session.lineage,
      tokens.accessToken,
      native ? undefined : tokens.refreshToken,
      tokens.expiry?.getTime(),
    );
    return native
      ? firstValueFrom(write.pipe(timeout(NATIVE_TOKEN_COPY_TIMEOUT_MS))).catch(
          () => undefined,
        )
      : firstValueFrom(write);
  }

  /**
   * The client's fetch, refusing auth metadata that names another provider than the one
   * the account signed in with, so the SDK never refreshes or revokes at a moved endpoint.
   * A refused answer fails as a network error would, and the SDK retries later.
   *
   * A binding saved before endpoints were pinned pins, on first use, the endpoints of
   * metadata naming its issuer: the issuer's own where it serves a document that agrees,
   * else the homeserver's, only on the issuer's own origin. A later document never
   * replaces the pin.
   */
  private pinnedProviderFetch(
    session: MatrixSession,
    signedIn: OidcSessionBinding,
  ): typeof globalThis.fetch {
    let binding = signedIn;
    return async (input, init) => {
      const response = await globalThis.fetch(input, init);
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        !response.ok ||
        url.origin !== new URL(session.baseUrl).origin ||
        !url.pathname.replace(/\/{2,}/g, '/').endsWith(AUTH_METADATA_PATH)
      ) {
        return response;
      }
      const body: unknown = await response
        .clone()
        .json()
        .catch(() => null);
      const live = isRecord(body) ? body : {};
      const issuer = live['issuer'];
      const tokenEndpoint = live['token_endpoint'];
      const revocationEndpoint = live['revocation_endpoint'];
      if (issuer !== binding.issuer) {
        throw new TypeError('The homeserver names another sign-in provider.');
      }
      if (!binding.tokenEndpoint) {
        // Invalid metadata passes through: the SDK refuses it itself.
        if (!isValidAuthMetadata(body)) {
          return response;
        }
        const verified = await verifiedEndpoints(
          body,
          binding.requiresIssuerConfirmation,
        ).catch(() => undefined);
        if (!verified) {
          if (!binding.requiresIssuerConfirmation) {
            binding = { ...binding, requiresIssuerConfirmation: true };
            await this.saveOidcBinding(session, binding);
          }
          throw new TypeError(
            "The homeserver's sign-in provider does not match the issuer's own metadata.",
          );
        }
        // Another answer may have pinned while this one was checked; compare with that pin.
        if (!binding.tokenEndpoint) {
          const { tokenEndpoint, revocationEndpoint } = verified;
          binding = {
            ...binding,
            tokenEndpoint,
            ...(revocationEndpoint ? { revocationEndpoint } : {}),
          };
          await this.saveOidcBinding(session, binding);
          return response;
        }
      }
      if (
        !sameEndpoint(tokenEndpoint, binding.tokenEndpoint) ||
        (binding.revocationEndpoint !== undefined &&
          revocationEndpoint !== undefined &&
          !sameEndpoint(revocationEndpoint, binding.revocationEndpoint))
      ) {
        throw new TypeError('The homeserver names another sign-in provider.');
      }
      return response;
    };
  }

  /**
   * Persist a binding's pin or confirmation requirement. A failed write is not fatal: the
   * client keeps it in memory, but the next launch decides again from scratch.
   */
  private async saveOidcBinding(
    session: MatrixSession,
    binding: OidcSessionBinding,
  ): Promise<void> {
    await firstValueFrom(
      this.storage.updateOidcBinding(session.userId, session.lineage, binding),
    ).catch((error: unknown) => {
      console.warn("Couldn't save the account's sign-in provider.", error);
    });
  }

  /** Drop an account's tracked OAuth pair if it still belongs to this client. */
  forgetOAuthTokens(userId: string, client: MatrixClient | null): void {
    if (client && this.oauthTokens.get(userId)?.client === client) {
      this.oauthTokens.delete(userId);
    }
  }
}
