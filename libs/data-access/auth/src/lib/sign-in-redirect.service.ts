import { Injectable, inject } from '@angular/core';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';
import { Observable, defer, map, switchMap, take } from 'rxjs';
import type { ValidatedAuthMetadata } from 'matrix-js-sdk';
import { SignInPageNotOpenedError } from './account-errors';
import { AuthService } from './auth.service';
import { OidcStateStore } from './oidc-state.store';
import { SsoStateStore } from './sso-state.store';

/** What an OIDC ("next-gen auth") redirect needs beyond the discovered provider. */
export interface OidcRedirectRequest {
  baseUrl: string;
  metadata: ValidatedAuthMetadata;
  /** `'create'` sends the user to the provider's registration flow instead of login. */
  prompt?: string;
  /** Re-auth reuses the stored device so the account returns without re-verification. */
  deviceId?: string;
  /** Re-auth and admin sign-in: the account to come back as; null for a plain login. */
  expectedUserId: string | null;
  /** The OAuth scope to ask for, in place of the ordinary one with a device. */
  scope?: string;
  /** Admin sign-in only: the admin page to return to, `''` for the directory. */
  adminReturnPath?: string;
}

/**
 * The SSO/OIDC redirect handoff: durably stash the sign-in state, THEN send the user to
 * the homeserver or provider. Both methods are cold and finite, and a failed stash write
 * errors without redirecting, since a callback with nothing to validate against would
 * only fail later and less legibly.
 */
@Injectable({ providedIn: 'root' })
export class SignInRedirectService {
  private readonly auth = inject(AuthService);
  private readonly handoff = inject(HostAuthenticationHandoffService);
  private readonly ssoState = inject(SsoStateStore);
  private readonly oidcState = inject(OidcStateStore);

  /**
   * Whether this app can offer legacy SSO: its login token is a bearer credential, so its
   * callback must come back to Trinity alone (not on Android, whose scheme any app can claim).
   */
  ssoAvailable(): boolean {
    return this.handoff.privateCallbackSupported();
  }

  /** Legacy SSO: stash a single-use state, then open the homeserver's SSO page. */
  startSso(
    baseUrl: string,
    deviceId?: string,
    expectedUserId?: string,
  ): Observable<void> {
    return defer(() => {
      // Single-use state bound to this round-trip; verified on the callback to prevent
      // login CSRF / token injection (esp. on the native deep-link, which any app can
      // invoke). Stashed in Preferences (not sessionStorage) so a native cold-start
      // relaunch — whose WebView has empty sessionStorage — can still validate. The write
      // is awaited so the stash is durable before the SSO redirect can return.
      const state = generateState();
      return this.ssoState
        .save(state, baseUrl, deviceId, expectedUserId)
        .then(() => {
          const callback = this.handoff.callback({
            webUrl: `${window.location.origin}/sso-callback`,
            appUrl: 'dev.trinityproject.trinity://sso-callback',
          });
          const redirect = `${callback.url}?sso_state=${encodeURIComponent(state)}`;
          return this.auth.getSsoUrl(baseUrl, redirect);
        });
    }).pipe(switchMap((url) => this.redirect({ url, privateCallback: true })));
  }

  /**
   * OIDC: build the PKCE authorization request (registering this client with the
   * provider if needed), stash the sign-in state, then open the authorization URL.
   */
  startOidc(request: OidcRedirectRequest): Observable<void> {
    return defer(() => {
      // The redirect_uri must byte-match a value registered with the provider — a clean
      // callback with no extra query params (the CSRF `state` rides OAuth's own param).
      // Private-use scheme redirects take the RFC 8252 §7.1 form: no authority, so a
      // SINGLE slash after the scheme. `//sso-callback` parses the callback as the
      // authority with an empty path, which providers that enforce the rule reject at
      // dynamic registration ("must not have an authority") before login can start.
      const callback = this.oidcCallback();
      const redirectUri = callback.url;
      return this.auth
        .buildOidcAuthorizationRequest({
          baseUrl: request.baseUrl,
          metadata: request.metadata,
          redirectUri,
          applicationType: callback.applicationType,
          ...(request.prompt ? { prompt: request.prompt } : {}),
          ...(request.deviceId ? { deviceId: request.deviceId } : {}),
          ...(request.scope ? { scope: request.scope } : {}),
        })
        .pipe(
          // Persisted on every platform, and awaited so it survives a native cold start
          // before the provider can redirect back. The SDK keeps no sign-in state of its
          // own, so this stash is the only copy.
          switchMap((authorization) =>
            this.oidcState
              .save({
                state: authorization.state,
                baseUrl: request.baseUrl,
                redirectUri,
                issuer: request.metadata.issuer,
                authorizationEndpoint: request.metadata.authorization_endpoint,
                tokenEndpoint: request.metadata.token_endpoint,
                revocationEndpoint: request.metadata.revocation_endpoint,
                clientId: authorization.clientId,
                deviceId: authorization.deviceId,
                codeVerifier: authorization.codeVerifier,
                expectedUserId: request.expectedUserId,
                adminReturnPath: request.adminReturnPath ?? null,
              })
              .then(() => authorization.url),
          ),
        );
    }).pipe(switchMap((url) => this.redirect({ url })));
  }

  /**
   * Whether the callback comes back as a deep link, which any app can send, so a forged
   * one may land before the genuine one.
   */
  callbackIsDeepLink(): boolean {
    return this.oidcCallback().applicationType === 'native';
  }

  /** Whether a sign-in sent out still waits for its callback; true when that can't be read. */
  async callbackExpected(): Promise<boolean> {
    try {
      return (
        (await this.ssoState.peek()).state !== null ||
        // An expired one of an admin still has its state.
        (await this.oidcState.peek()).codeVerifier !== null
      );
    } catch {
      return true;
    }
  }

  private oidcCallback() {
    return this.handoff.callback({
      webUrl: `${window.location.origin}/sso-callback`,
      appUrl: 'dev.trinityproject.trinity:/sso-callback',
    });
  }

  private redirect(request: {
    readonly url: string;
    readonly privateCallback?: boolean;
  }): Observable<void> {
    return this.handoff.open(request).pipe(
      take(1),
      map((outcome) => {
        const closedByPerson =
          outcome.kind === 'rejected' &&
          outcome.diagnostic.code === 'authentication-cancelled';
        if (outcome.kind !== 'completed' && !closedByPerson) {
          throw new SignInPageNotOpenedError();
        }
      }),
    );
  }
}

/** A random, single-use state/nonce token (hex). */
function generateState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
