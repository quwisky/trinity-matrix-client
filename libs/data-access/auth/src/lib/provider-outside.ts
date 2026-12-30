import type { ValidatedAuthMetadata } from 'matrix-js-sdk';
import { isPartOfServer } from './part-of-server';

/** The provider and the server it is not part of, as hosts to show. */
export interface OutsideProvider {
  readonly provider: string;
  readonly homeserver: string;
}

/**
 * The first provider address (a sign-in page, token, revocation or device endpoint, or the
 * issuer) outside the Matrix server named `server`; null when all belong to it.
 */
export function providerOutside(
  metadata: ValidatedAuthMetadata,
  server: string,
): OutsideProvider | null {
  const outside = [
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.revocation_endpoint,
    metadata.device_authorization_endpoint,
    metadata.issuer,
  ]
    .filter((url) => url !== undefined)
    .find((url) => !isPartOfServer(url, server));
  return outside === undefined
    ? null
    : {
        provider: hostOf(outside),
        homeserver: hostOf(`https://${server.replace(/^\/+/, '')}`),
      };
}

/** A URL's host as shown to the user, or the value itself when it is not a URL. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
