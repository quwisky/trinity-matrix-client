import type {
  AuthService,
  OidcGrantContext,
  OidcStateStash,
} from '@trinity/data-access/auth';
import { KeyedError } from '@trinity/util/matrix';
import { knownSignInError } from '../account-establishment-outcome';
import type { AuthMessage } from '../auth-message';

/**
 * What the exchange needs, from the stash and the callback's RFC 9207 `iss`, by which it checks
 * that the answer comes from the provider it started with. Null when something is missing:
 * matrix-js-sdk keeps no sign-in state of its own, so the stash is the only source.
 */
export function oidcGrantContext(
  stash: OidcStateStash,
  iss: string | null,
): OidcGrantContext | null {
  if (
    !stash.baseUrl ||
    !stash.redirectUri ||
    !stash.clientId ||
    !stash.deviceId ||
    !stash.codeVerifier ||
    !stash.issuer ||
    !stash.authorizationEndpoint ||
    !stash.tokenEndpoint
  ) {
    return null;
  }
  return {
    baseUrl: stash.baseUrl,
    redirectUri: stash.redirectUri,
    clientId: stash.clientId,
    deviceId: stash.deviceId,
    codeVerifier: stash.codeVerifier,
    issuer: stash.issuer,
    authorizationEndpoint: stash.authorizationEndpoint,
    tokenEndpoint: stash.tokenEndpoint,
    ...(stash.revocationEndpoint
      ? { revocationEndpoint: stash.revocationEndpoint }
      : {}),
    ...(iss !== null ? { iss } : {}),
  };
}

/**
 * A provider that pruned our dynamic registration fails with invalid_client forever; forget
 * the cached client id so the next attempt re-registers.
 */
export function forgetRejectedClient(
  auth: AuthService,
  { baseUrl, issuer }: OidcGrantContext,
  err: unknown,
): void {
  if (!/invalid_client/i.test(rawMessage(err))) return;
  auth
    .forgetOidcClientId(baseUrl, issuer)
    .subscribe({ error: () => undefined });
}

/** Errors the auth library neither names nor keys keep their own words: the provider's, mostly. */
export function callbackErrorMessage(err: unknown): AuthMessage {
  const known = knownSignInError(err);
  if (known) return known;
  return err instanceof KeyedError
    ? { key: err.messageKey, params: err.messageParams }
    : { text: rawMessage(err) };
}

function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
