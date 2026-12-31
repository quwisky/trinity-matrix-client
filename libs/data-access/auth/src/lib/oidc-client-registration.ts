import { inject } from '@angular/core';
import {
  OAuth2,
  OAuth2Error,
  OAuthGrantType,
  type OAuthRegistrationRequest,
  type ValidatedAuthMetadata,
} from 'matrix-js-sdk';
import { Observable, defer, firstValueFrom, from } from 'rxjs';
import { DevicePreferenceStorageService } from '@trinity/platform-native';
import { HostAuthenticationHandoffService } from '@trinity/runtime/host';

/** The app's own https page: the `client_uri` where the redirect is not an https page. */
const CLIENT_URI = 'https://trinity.trinityproject.dev';
/**
 * Preferences key prefix for the dynamic-registration client id, cached per homeserver
 * and issuer ({@link clientIdKey}).
 * Versioned: a registration pins the redirect_uris it was created with, so changing the
 * redirect_uri we send strands every id cached under the old shape (the provider then
 * rejects the authorization with a redirect mismatch, which is NOT the `invalid_client`
 * that {@link OidcClientRegistration.forget} recovers from). Bump on any change to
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

/**
 * The client ids this app has at the providers, registered once and kept on the device, for
 * {@link OidcClientService}. Create it in an injection context.
 */
export class OidcClientRegistration {
  private readonly storage = inject(DevicePreferenceStorageService);
  /** Names the client after the host app; Trinity Next keeps its ids in its own storage. */
  private readonly handoff = inject(HostAuthenticationHandoffService);

  /**
   * Resolve the dynamic-registration client id for a homeserver's issuer, registering
   * once and caching it in Preferences so a later launch (or account) reuses it instead
   * of minting a fresh registration each time.
   */
  clientId(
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

  forget(baseUrl: string, issuer: string): Observable<void> {
    return this.storage.remove(clientIdKey(baseUrl, issuer));
  }

  deviceGrantClientId(
    metadata: ValidatedAuthMetadata,
    homeserverUrl: string,
  ): Observable<string> {
    return defer(() =>
      from(this.resolveDeviceGrantClientId(metadata, homeserverUrl)),
    );
  }

  forgetDeviceGrant(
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
