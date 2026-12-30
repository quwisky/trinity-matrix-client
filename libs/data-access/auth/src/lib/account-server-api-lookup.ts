import {
  HTTPError,
  MatrixError,
  createClient,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import { Observable, catchError, defer, from, map, of } from 'rxjs';
import { isSecureAddress } from '@trinity/util/matrix';
import type { AccountServerApi } from './account-server-api';

/**
 * The server answered without offering OAuth 2.0 metadata: `M_UNRECOGNIZED`, or a client
 * error or 501 from it or its proxy. A timeout, rate limiting, a 5xx, no connection or a
 * body that isn't valid metadata (a captive portal) leave the answer unknown.
 */
export function lacksAuthMetadata(err: unknown): boolean {
  if (err instanceof MatrixError && err.errcode === 'M_UNRECOGNIZED') {
    return true;
  }
  if (!(err instanceof HTTPError)) return false;
  const status = err.httpStatus ?? 0;
  return (
    status === 501 ||
    (status >= 400 && status < 500 && status !== 408 && status !== 429)
  );
}

// The message of the SDK's OAuth2Error.OpSupport, thrown for metadata that fails validation.
const INVALID_AUTH_METADATA =
  'Configured OAuth2 OP does not support required functions';

/** {@link lacksAuthMetadata}, or the server's metadata is unusable, so it can't sign anyone in. */
export function offersNoOAuthSignIn(err: unknown): boolean {
  return (
    lacksAuthMetadata(err) ||
    (err instanceof Error && err.message === INVALID_AUTH_METADATA)
  );
}

/** Whether every provider address a sign-in opens or sends codes and tokens to is secure. */
export function hasSecureEndpoints(metadata: ValidatedAuthMetadata): boolean {
  return [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
    metadata.revocation_endpoint,
    metadata.device_authorization_endpoint,
  ].every((url) => url === undefined || isSecureAddress(url));
}

/** MAS is known by its token endpoint, whose path always ends this way. */
export function isMasTokenEndpoint(tokenEndpoint: string): boolean {
  try {
    return new URL(tokenEndpoint).pathname.endsWith('/oauth2/token');
  } catch {
    return false;
  }
}

/**
 * The URL comes from homeserver-controlled metadata, so it is validated as https before
 * it is surfaced; a non-https value is rejected, not opened.
 */
export function serverApi(baseUrl: string): Observable<AccountServerApi> {
  return defer(() => from(createClient({ baseUrl }).getAuthMetadata())).pipe(
    map((config): AccountServerApi => {
      const url = config.account_management_uri;
      return {
        kind: 'oauth',
        management:
          url && /^https:\/\//i.test(url)
            ? {
                url,
                actionsSupported:
                  config.account_management_actions_supported ?? [],
              }
            : null,
        isMas: isMasTokenEndpoint(config.token_endpoint),
      };
    }),
    catchError((err: unknown) =>
      of<AccountServerApi>(
        lacksAuthMetadata(err) ? { kind: 'legacy' } : { kind: 'unknown' },
      ),
    ),
  );
}
