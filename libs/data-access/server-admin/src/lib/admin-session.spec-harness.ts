import { vi } from 'vitest';
import type { AdminGrant } from '@trinity/util/matrix';

export const HOMESERVER = 'https://hs.example';
export const SIGN_IN_SERVICE = 'https://mas.example/auth/';

const METADATA = {
  issuer: SIGN_IN_SERVICE,
  authorization_endpoint: `${SIGN_IN_SERVICE}authorize`,
  token_endpoint: `${SIGN_IN_SERVICE}oauth2/token`,
  revocation_endpoint: `${SIGN_IN_SERVICE}oauth2/revoke`,
  registration_endpoint: `${SIGN_IN_SERVICE}oauth2/registration`,
  response_modes_supported: ['query', 'fragment'],
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
};

export function grantFor(
  accountId: string,
  changes: Partial<AdminGrant> = {},
): AdminGrant {
  return {
    accountId,
    homeserverUrl: HOMESERVER,
    accessToken: 'at-1',
    refreshToken: 'rt-1',
    expiresAt: Date.now() + 300_000,
    issuer: METADATA.issuer,
    clientId: 'trinity',
    tokenEndpoint: METADATA.token_endpoint,
    revocationEndpoint: METADATA.revocation_endpoint,
    ...changes,
  };
}

/** How the fake homeserver answers one request. */
export type Answer = (
  signal?: AbortSignal | null,
) => Response | Promise<Response>;

/**
 * Replaces `fetch` with a sign-in service that renews to `at-2`, `at-3`…, and a homeserver that
 * answers each admin request with the next of `answers`, then the last again.
 */
export function stubAdminNetwork(...answers: Answer[]) {
  const remaining = [...answers];
  const network = {
    metadata: METADATA as Record<string, unknown>,
    /** In place of `metadata`. */
    metadataAnswer: undefined as Answer | undefined,
    renewal: 'accepted' as
      'accepted' | 'refused' | 'unavailable' | 'down' | 'redirected',
    /** Holds back the answer of a renewal the service has already done. */
    renewalHeld: undefined as Promise<void> | undefined,
    revocation: 'accepted' as 'accepted' | 'down' | 'stalled',
    /** Method, address without its query, and access token of each homeserver request. */
    asked: [] as string[],
    /** The refresh token each renewal spent, and where it was sent. */
    renewed: [] as string[],
    revoked: [] as string[],
    /** Every address something was sent to. */
    addresses: [] as string[],
  };
  let issued = 1;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      // As `fetch`: with an aborted signal nothing is sent.
      init.signal?.throwIfAborted();
      const url = new URL(input instanceof Request ? input.url : String(input));
      const form = new URLSearchParams(String(init.body ?? ''));
      network.addresses.push(url.origin + url.pathname);
      if (url.pathname === '/_matrix/client/v1/auth_metadata') {
        return network.metadataAnswer
          ? network.metadataAnswer(init.signal)
          : Response.json(network.metadata);
      }
      if (url.pathname.endsWith('/oauth2/token')) {
        network.renewed.push(form.get('refresh_token') ?? '');
        if (network.renewal === 'down') throw new TypeError('Failed to fetch');
        if (network.renewal === 'unavailable') {
          return new Response('Bad gateway', { status: 502 });
        }
        if (network.renewal === 'redirected' && init.redirect === 'error') {
          throw new TypeError('Failed to fetch');
        }
        // Whoever a redirect names refuses.
        if (network.renewal === 'refused' || network.renewal === 'redirected') {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        issued += 1;
        const tokens = {
          token_type: 'Bearer',
          access_token: `at-${issued}`,
          refresh_token: `rt-${issued}`,
          expires_in: 300,
        };
        await network.renewalHeld;
        return Response.json(tokens);
      }
      if (url.pathname.endsWith('/oauth2/revoke')) {
        network.revoked.push(form.get('token') ?? '');
        if (network.revocation === 'down') {
          throw new TypeError('Failed to fetch');
        }
        if (network.revocation === 'stalled') return neverAnswer(init.signal);
        return new Response('', { status: 200 });
      }
      const token = new Headers(init.headers).get('authorization');
      network.asked.push(
        `${init.method ?? 'GET'} ${url.pathname} ${token?.replace('Bearer ', '')}`,
      );
      const answer = remaining.length > 1 ? remaining.shift() : remaining[0];
      return answer ? answer(init.signal) : Response.json({});
    }),
  );
  return network;
}

/** Like `fetch`, fails once `signal` aborts. */
export function neverAnswer(signal?: AbortSignal | null): Promise<never> {
  return new Promise((_, reject) =>
    signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    ),
  );
}

/** How a sign-in service refuses a token: without the `errcode` the SDK looks for. */
export const plain401 = () =>
  Response.json(
    { errors: [{ title: 'Unknown access token' }] },
    { status: 401 },
  );

export const unknownToken = () =>
  Response.json({ errcode: 'M_UNKNOWN_TOKEN', error: 'x' }, { status: 401 });

export const forbidden = () =>
  Response.json({ errcode: 'M_FORBIDDEN', error: 'x' }, { status: 403 });
