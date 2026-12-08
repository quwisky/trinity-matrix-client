import {
  OAuth2,
  createClient,
  type BearerTokenResponse,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import {
  type OidcSessionBinding,
  verifiedEndpoints,
} from '@trinity/util/matrix';
import type { OidcGrantContext } from './oidc-client.service';

/** Token revocation at the provider (RFC 7009), for {@link OidcClientService}. */
export class OidcRevocation {
  /** Hand back tokens from a grant that succeeded but could not be turned into a session. */
  revokeGranted(
    metadata: ValidatedAuthMetadata,
    context: OidcGrantContext,
    token: BearerTokenResponse,
  ): Promise<void> {
    const auth = new OAuth2(metadata, { clientId: context.clientId });
    return this.revokeBoth(auth, {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
    });
  }

  async revoke(
    homeserverUrl: string,
    binding: OidcSessionBinding,
    tokens: { accessToken?: string; refreshToken?: string },
  ): Promise<void> {
    const revocationEndpoint =
      binding.revocationEndpoint ??
      (await this.unpinnedRevocationEndpoint(homeserverUrl, binding));
    if (!revocationEndpoint) return;
    // OAuth2.revokeToken reads only the revocation endpoint.
    const metadata = {
      issuer: binding.issuer,
      revocation_endpoint: revocationEndpoint,
    } as ValidatedAuthMetadata;
    const auth = new OAuth2(metadata, { clientId: binding.clientId });
    await this.revokeBoth(auth, tokens);
  }

  /**
   * The revocation endpoint for a binding saved before endpoints were pinned, chosen as a
   * refresh pins it: the issuer's own where its document agrees, else the homeserver's
   * unless the issuer must confirm it. Throws when the homeserver names another issuer or
   * the endpoint is not confirmed; undefined when no revocation endpoint is usable.
   */
  private async unpinnedRevocationEndpoint(
    homeserverUrl: string,
    binding: OidcSessionBinding,
  ): Promise<string | undefined> {
    const live = await createClient({
      baseUrl: homeserverUrl,
    }).getAuthMetadata();
    if (live.issuer !== binding.issuer) {
      console.warn(
        `Not revoking tokens: the homeserver now names issuer ${live.issuer}, not ${binding.issuer}`,
      );
      throw new Error('The homeserver names another issuer.');
    }
    const { revocationEndpoint } = await verifiedEndpoints(
      live,
      binding.requiresIssuerConfirmation,
    );
    return revocationEndpoint;
  }

  /** POST a revocation for each token present. Concurrent: neither gates the other. */
  private async revokeBoth(
    auth: OAuth2,
    tokens: { accessToken?: string; refreshToken?: string },
  ): Promise<void> {
    const calls: Promise<void>[] = [];
    if (tokens.refreshToken) {
      calls.push(auth.revokeToken(tokens.refreshToken, 'refresh_token'));
    }
    if (tokens.accessToken) {
      calls.push(auth.revokeToken(tokens.accessToken, 'access_token'));
    }
    await Promise.all(calls);
  }
}
