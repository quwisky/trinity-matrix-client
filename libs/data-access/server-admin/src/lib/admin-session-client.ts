import {
  HTTPError,
  HttpApiEvent,
  MatrixError,
  Method,
  createClient,
  isOAuth2ErrorResponse,
  type MatrixClient,
} from 'matrix-js-sdk';
import type { Logger } from 'matrix-js-sdk/lib/logger';
import { Observable, defer } from 'rxjs';
import { isSameUrl } from '@trinity/util/matrix';
import { ServerAdminError } from './server-admin-error';
import type { AdminGrant } from './server-sign-in.port';

export interface AdminSession {
  readonly client: MatrixClient;
  /** Ends in `/`; MAS's admin interface is below it. */
  readonly signInServiceUrl: string;
}

const AUTH_METADATA_PATH = '/_matrix/client/v1/auth_metadata';

const ignore = (): void => undefined;

/** The SDK logs the address of every request, and admin addresses name users. */
const SILENT_LOGGER: Logger = {
  trace: ignore,
  debug: ignore,
  info: ignore,
  warn: ignore,
  error: ignore,
  getChild: () => SILENT_LOGGER,
};

/** The client is never started, so it only sends requests and renews its token, in memory. */
export function createAdminSession(grant: AdminGrant): AdminSession {
  const client: MatrixClient = createClient({
    baseUrl: grant.homeserverUrl,
    accessToken: grant.accessToken,
    refreshToken: grant.refreshToken,
    oauthClientId: grant.clientId,
    onTokenRefresh: ignore,
    // Without its refresh token the SDK doesn't try again, and neither does `renew`.
    fetchFn: pinnedFetch(grant, () => {
      client.http.opts.refreshToken = undefined;
    }),
    logger: SILENT_LOGGER,
  });
  if (grant.expiresAt !== undefined) {
    // Takes effect at once: for the token the client already has, nothing is awaited.
    void client.http.adoptOAuthTokens({
      accessToken: grant.accessToken,
      expiry: new Date(grant.expiresAt),
    });
  }
  return {
    client,
    // The token endpoint is `oauth2/token` below the service's own address.
    signInServiceUrl: new URL('..', grant.tokenEndpoint).href,
  };
}

/**
 * Refuses auth metadata that names another sign-in service than the one that granted the access,
 * so the SDK never sends the tokens to a moved endpoint. Reports when that service refuses to
 * renew, which the SDK's own answer doesn't tell apart from a lost connection.
 */
function pinnedFetch(
  grant: AdminGrant,
  onRenewalRefused: () => void,
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await globalThis.fetch(input, init);
    const address = input instanceof Request ? input.url : String(input);
    if (isSameUrl(address, grant.tokenEndpoint)) {
      if (await isRefusedRenewal(response)) onRenewalRefused();
    } else if (
      response.ok &&
      new URL(address).pathname.endsWith(AUTH_METADATA_PATH) &&
      !namesGrantingService(await bodyOf(response), grant)
    ) {
      throw new TypeError('The homeserver names another sign-in service.');
    }
    return response;
  };
}

/** By the SDK's own rule: any other failure may pass. */
async function isRefusedRenewal(response: Response): Promise<boolean> {
  return (
    (response.status === 400 || response.status === 401) &&
    isOAuth2ErrorResponse(await bodyOf(response))
  );
}

function namesGrantingService(metadata: unknown, grant: AdminGrant): boolean {
  const named = (metadata ?? {}) as Record<string, unknown>;
  return (
    named['issuer'] === grant.issuer &&
    isSameUrl(named['token_endpoint'], grant.tokenEndpoint) &&
    grant.revocationEndpoint !== undefined &&
    isSameUrl(named['revocation_endpoint'], grant.revocationEndpoint)
  );
}

function bodyOf(response: Response): Promise<unknown> {
  return response
    .clone()
    .json()
    .catch(() => null);
}

/**
 * Sends a request that carries the session's token. After a 401 the token is renewed once; then a
 * read is repeated once, and a write never. Fails with `not-accepted` when the request was refused
 * for its token. If renewing didn't help, the client also emits `Session.logged_out`, which
 * ends the access. Cold.
 */
export function authorizedRequest<T>(
  { client }: AdminSession,
  method: Method,
  send: () => Promise<T>,
): Observable<T> {
  return defer(async () => {
    const tokenBefore = client.http.opts.accessToken;
    try {
      return await send();
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      // Another request may have renewed it meanwhile; renewing again would revoke that token.
      if (client.http.opts.accessToken === tokenBefore) {
        await renew(client, error);
      }
    }
    if (method !== Method.Get) throw new ServerAdminError('not-accepted');
    try {
      return await send();
    } catch (error) {
      throw isUnauthorized(error) ? accessOver(client) : error;
    }
  });
}

async function renew(client: MatrixClient, rejection: HTTPError) {
  const sdkGaveUp =
    rejection instanceof MatrixError && rejection.errcode === 'M_UNKNOWN_TOKEN';
  if (sdkGaveUp) throw accessOver(client);
  if (await client.http.refreshOAuthTokens()) return;
  throw client.http.opts.refreshToken ? rejection : accessOver(client);
}

/** Says what the SDK says about a 401 it recognises, so that whoever holds the client hears it. */
function accessOver(client: MatrixClient): ServerAdminError {
  client.emit(
    HttpApiEvent.SessionLoggedOut,
    new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }, 401),
  );
  return new ServerAdminError('not-accepted');
}

function isUnauthorized(error: unknown): error is HTTPError {
  return error instanceof HTTPError && error.httpStatus === 401;
}
