import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DevicePreferenceStorageService } from '@trinity/platform-native';
import { isFresh } from './stash-freshness';

const STATE_KEY = 'oidc.state';
const BASE_URL_KEY = 'oidc.baseUrl';
const STARTED_KEY = 'oidc.startedAt';
const REDIRECT_URI_KEY = 'oidc.redirectUri';
const ISSUER_KEY = 'oidc.issuer';
const AUTHORIZATION_ENDPOINT_KEY = 'oidc.authorizationEndpoint';
const TOKEN_ENDPOINT_KEY = 'oidc.tokenEndpoint';
const REVOCATION_ENDPOINT_KEY = 'oidc.revocationEndpoint';
const CLIENT_ID_KEY = 'oidc.clientId';
const DEVICE_ID_KEY = 'oidc.deviceId';
const CODE_VERIFIER_KEY = 'oidc.codeVerifier';
const EXPECTED_USER_ID_KEY = 'oidc.expectedUserId';
const ADMIN_RETURN_PATH_KEY = 'oidc.adminReturnPath';
/**
 * Keys of an older format whose blob held a PKCE code_verifier in plaintext. Nothing
 * writes them now; {@link OidcStateStore.clear} purges them rather than leaving an
 * abandoned one on disk. Drop in a later release.
 */
const LEGACY_KEYS = ['oidc.ssKey', 'oidc.ssBlob'] as const;
/** How long an expired admin sign-in is still known, for a late answer to lead back. */
const LATE_ADMIN_ANSWER_MS = 24 * 60 * 60 * 1000;
/** Everything but what tells a late answer to an admin sign-in from any other. */
const EXPIRING_KEYS = [
  BASE_URL_KEY,
  REDIRECT_URI_KEY,
  ISSUER_KEY,
  AUTHORIZATION_ENDPOINT_KEY,
  TOKEN_ENDPOINT_KEY,
  REVOCATION_ENDPOINT_KEY,
  CLIENT_ID_KEY,
  DEVICE_ID_KEY,
  CODE_VERIFIER_KEY,
  ...LEGACY_KEYS,
] as const;

/** What {@link OidcStateStore.save} persists across the OIDC authorization round-trip. */
export interface OidcStateSave {
  /** The provider-facing OAuth `state`, verified against the callback's `state` param. */
  state: string;
  baseUrl: string;
  /** The redirect URI used to build the request; needed to rebuild the token refresher. */
  redirectUri: string;
  /** The OIDC issuer; lets the callback forget a stale client registration on failure. */
  issuer: string;
  /**
   * The provider endpoints checked before the redirect. The exchange redeems the code at
   * this token endpoint and refuses homeserver metadata that no longer names them.
   */
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string;
  /** The registered client id this request was built with. */
  clientId: string;
  /** The device id the SDK minted for this request. */
  deviceId: string;
  /** SECRET. The PKCE code_verifier the token exchange must present. */
  codeVerifier: string;
  /**
   * Re-auth and admin sign-in: the account this round-trip is for. A provider holding
   * a browser session can authorize with no interaction and return a DIFFERENT account,
   * and nothing in the token response says whose it is — so the callback compares this
   * against `whoami` before anything is persisted. Null for an ordinary login, where any
   * account the user picks is the right answer.
   */
  expectedUserId: string | null;
  /**
   * Marks an admin sign-in, which must never establish an account: the admin page to return
   * to, `''` for the directory. Null for every other sign-in.
   */
  adminReturnPath: string | null;
}

/** The single-use OIDC stash read back on the callback (each field may be absent). */
export interface OidcStateStash {
  state: string | null;
  baseUrl: string | null;
  redirectUri: string | null;
  issuer: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  revocationEndpoint: string | null;
  clientId: string | null;
  deviceId: string | null;
  codeVerifier: string | null;
  expectedUserId: string | null;
  adminReturnPath: string | null;
}

const EMPTY_STASH: OidcStateStash = {
  state: null,
  baseUrl: null,
  redirectUri: null,
  issuer: null,
  authorizationEndpoint: null,
  tokenEndpoint: null,
  revocationEndpoint: null,
  clientId: null,
  deviceId: null,
  codeVerifier: null,
  expectedUserId: null,
  adminReturnPath: null,
};

/**
 * Persists the OIDC PKCE round-trip state across the authorization redirect via Capacitor
 * Preferences (localStorage on web, native key-value on device).
 *
 * This store is the sole custodian of that state: the SDK persists nothing. Preferences
 * also survives a native/Electron process eviction and reaches the app's WebView after a
 * system-browser round-trip, so a cold-start deep-link callback can still complete the
 * token exchange.
 *
 * SECURITY: unlike {@link SsoStateStore} (which holds only a non-secret nonce),
 * `codeVerifier` here is the PKCE **code_verifier** — a short-lived secret. It is
 * single-use ({@link peek} then {@link clear}, only once the callback's state matches),
 * time-boxed (10 min), and never logged. Do not extend the TTL or reuse the stash.
 *
 * It is written on **every** platform, because skipping the write would break web login.
 * On web that means localStorage — accepted, because the single-use + TTL discipline
 * above is the mitigation, and script that can read localStorage can read sessionStorage
 * in the same document anyway.
 */
@Injectable({ providedIn: 'root' })
export class OidcStateStore {
  private readonly storage = inject(DevicePreferenceStorageService);

  /** Stash the round-trip state before redirecting to the OIDC provider. */
  async save(params: OidcStateSave): Promise<void> {
    // Absent rather than empty for an ordinary login, so a stale value can never be read
    // back as an expectation. Removed before the write, so a re-auth another tab saves in
    // between keeps its expectation.
    if (!params.expectedUserId) {
      await firstValueFrom(this.storage.remove(EXPECTED_USER_ID_KEY));
    }
    if (params.adminReturnPath === null) {
      await firstValueFrom(this.storage.remove(ADMIN_RETURN_PATH_KEY));
    }
    await firstValueFrom(
      this.storage.setMany([
        { key: STATE_KEY, value: params.state },
        { key: BASE_URL_KEY, value: params.baseUrl },
        { key: STARTED_KEY, value: String(Date.now()) },
        { key: REDIRECT_URI_KEY, value: params.redirectUri },
        { key: ISSUER_KEY, value: params.issuer },
        {
          key: AUTHORIZATION_ENDPOINT_KEY,
          value: params.authorizationEndpoint,
        },
        { key: TOKEN_ENDPOINT_KEY, value: params.tokenEndpoint },
        { key: REVOCATION_ENDPOINT_KEY, value: params.revocationEndpoint },
        { key: CLIENT_ID_KEY, value: params.clientId },
        { key: DEVICE_ID_KEY, value: params.deviceId },
        { key: CODE_VERIFIER_KEY, value: params.codeVerifier },
        ...(params.expectedUserId
          ? [{ key: EXPECTED_USER_ID_KEY, value: params.expectedUserId }]
          : []),
        ...(params.adminReturnPath !== null
          ? [{ key: ADMIN_RETURN_PATH_KEY, value: params.adminReturnPath }]
          : []),
      ]),
    );
  }

  /**
   * Read the stash WITHOUT clearing it, returning an empty stash when nothing was saved
   * or it is older than the TTL; one of an admin sign-in then still says which it was, so that
   * its late answer can lead back to the admin page. The callback verifies the returned state against this
   * before {@link clear}ing — so a forged/mismatched callback (any app can fire the
   * shared deep-link scheme) can't wipe an in-flight login's stash.
   */
  async peek(): Promise<OidcStateStash> {
    const [
      state,
      baseUrl,
      startedAt,
      redirectUri,
      issuer,
      clientId,
      deviceId,
      codeVerifier,
      expectedUserId,
      authorizationEndpoint,
      tokenEndpoint,
      revocationEndpoint,
      adminReturnPath,
    ] = await firstValueFrom(
      this.storage.getMany([
        STATE_KEY,
        BASE_URL_KEY,
        STARTED_KEY,
        REDIRECT_URI_KEY,
        ISSUER_KEY,
        CLIENT_ID_KEY,
        DEVICE_ID_KEY,
        CODE_VERIFIER_KEY,
        EXPECTED_USER_ID_KEY,
        AUTHORIZATION_ENDPOINT_KEY,
        TOKEN_ENDPOINT_KEY,
        REVOCATION_ENDPOINT_KEY,
        ADMIN_RETURN_PATH_KEY,
      ]),
    );

    const fresh = isFresh(startedAt);
    if (!fresh) {
      // Bin it rather than just refusing to serve it. The stash holds the PKCE
      // code_verifier — a secret — in plaintext, and the TTL is only enforced at READ
      // time, so an abandoned login would leave it on disk until something reads or
      // overwrites it. It is spent either way; a secret should not outlive its purpose.
      // Best-effort: a failed cleanup must not turn a "nothing stashed" answer into a
      // rejection.
      //
      // This does NOT weaken the verify-before-clear contract: that exists so a forged
      // callback cannot wipe a LIVE stash, and this one is already dead.
      if (
        state === null ||
        adminReturnPath === null ||
        !isFresh(startedAt, LATE_ADMIN_ANSWER_MS)
      ) {
        await this.clear().catch(() => undefined);
        return EMPTY_STASH;
      }
      await this.remove(EXPIRING_KEYS).catch(() => undefined);
      return { ...EMPTY_STASH, state, expectedUserId, adminReturnPath };
    }
    return {
      state,
      baseUrl,
      redirectUri,
      issuer,
      authorizationEndpoint,
      tokenEndpoint,
      revocationEndpoint,
      clientId,
      deviceId,
      codeVerifier,
      expectedUserId,
      adminReturnPath,
    };
  }

  /** Remove every OIDC-state key. */
  async clear(): Promise<void> {
    await this.remove([
      ...EXPIRING_KEYS,
      STARTED_KEY,
      STATE_KEY,
      EXPECTED_USER_ID_KEY,
      ADMIN_RETURN_PATH_KEY,
    ]);
  }

  private async remove(keys: readonly string[]): Promise<void> {
    await firstValueFrom(this.storage.removeMany([...keys]));
  }
}
