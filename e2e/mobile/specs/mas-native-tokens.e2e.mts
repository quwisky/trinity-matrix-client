import { browser, expect } from '@wdio/globals';
import { randomBytes } from 'node:crypto';
import {
  registerMasAdmin,
  registerMasUser,
  type MasAccount,
} from '../../support/mas-account.mts';
import { resolveMasEnabled } from '../../support/homeserver/kind.mts';
import { readSession } from '../../support/session.mts';
import {
  fillByLabel,
  signInPageShown,
  tap,
  waitForDurableActiveAccount,
  waitForRooms,
} from '../support/app.mts';
import {
  accessTokenDigest,
  accountDatabases,
  deviceCryptoStore,
  documentNow,
  homeserverRefusalsSince,
  jsStoreHasRefreshToken,
  masTokenPair,
  NATIVE_CRYPTO_STORE,
  nativeKeyStatus,
  overwriteJsAccessToken,
  recordRequests,
  revokeSessionAtMas,
  seedAccountFromOlderBuild,
  settleOnRooms,
  signInOnProviderPage,
  storedAccount,
  tokenEndpointRequests,
  vaultAnswer,
  waitForAppSync,
  waitForVaultTokenLife,
  whoamiWithVaultToken,
  type StoredAccount,
} from '../support/mas.mts';
import { onlyOn } from '../support/platform.mts';
import { resetApp, restartApp } from '../support/session.mts';

// A real OAuth account through the whole app on Android, against a real MAS, whose token grants
// come from native code: the browser journeys run on web, which has no vault. Opt-in:
// TRINITY_E2E_MAS=1 adds the stack and prepares the emulator (e2e/mobile/run.mts). MAS's access
// tokens live 60 s, so each refresh below takes about a minute.

/** Up to one 60 s token lifetime, one /sync long poll (30 s) and the retry after it. */
const REFRESH_TIMEOUT_MS = 180_000;

const freshAccount = async (
  prefix: string,
  register = registerMasUser,
): Promise<MasAccount> => {
  const mas = readSession().homeserver?.mas;
  if (!mas) throw new Error('the MAS stack is not running');
  return register(mas, `${prefix}-${randomBytes(4).toString('hex')}`);
};

/** Wait for native to replace the access token whose digest is `before`. */
async function refreshedFrom(
  account: StoredAccount,
  before: string | undefined,
): Promise<void> {
  await browser.waitUntil(
    async () => {
      const { kind, accessTokenDigest: digest } = await vaultAnswer(account);
      return kind === 'current' && digest !== before;
    },
    {
      timeout: REFRESH_TIMEOUT_MS,
      interval: 5_000,
      timeoutMsg: 'the vault never showed a new access token',
    },
  );
}

async function expectSignedInFromVault(account: StoredAccount): Promise<void> {
  expect(await vaultAnswer(account)).toEqual(
    expect.objectContaining({ kind: 'current' }),
  );
  expect(await jsStoreHasRefreshToken(account.userId)).toBe(false);
  expect(await whoamiWithVaultToken(account)).toEqual({
    status: 200,
    userId: account.userId,
    deviceId: account.deviceId,
  });
}

describe('an OAuth account through the native token vault', () => {
  let provider: MasAccount | undefined;
  let signedIn: StoredAccount | undefined;

  const signedInAccount = (test: Mocha.Context): StoredAccount => {
    if (!signedIn) test.skip();
    return signedIn as StoredAccount;
  };

  before(function skipWithoutMas(this: Mocha.Context) {
    onlyOn(
      'android',
      'iOS has no CI runner that can run the MAS stack, and this drives Custom Tabs',
    ).call(this);
    if (!readSession().homeserver?.mas) {
      // A run that asked for the stack must not go green with no test run.
      if (resolveMasEnabled()) {
        throw new Error(
          'TRINITY_E2E_MAS=1, but the E2E session has no MAS account',
        );
      }
      console.log(
        `[mobile] skipped: ${this.test?.parent?.fullTitle() ?? ''} — needs the MAS stack (TRINITY_E2E_MAS=1)`,
      );
      this.skip();
    }
  });

  it('signs a fresh account in on the provider page, and the vault owns its tokens', async function (this: Mocha.Context) {
    this.timeout(300_000);
    await resetApp();
    await recordRequests();
    // An admin, for the admin sign-in below: Chrome keeps this person's session at MAS.
    provider = await freshAccount('android-mas', registerMasAdmin);

    await fillByLabel('Homeserver', provider.hs);
    await tap('//button[normalize-space()="Continue"]');
    await signInOnProviderPage(provider);
    await settleOnRooms();

    const account = await storedAccount();
    expect(account.userId).toBe(`@${provider.user}:${provider.serverName}`);
    await expectSignedInFromVault(account);
    // The code exchange is the app's own, in JS.
    expect(await tokenEndpointRequests(account.tokenEndpoint)).toBe(1);
    signedIn = account;
  });

  it('stays signed in through a refresh that native code made', async function (this: Mocha.Context) {
    this.timeout(REFRESH_TIMEOUT_MS + 150_000);
    const account = signedInAccount(this);
    const before = await vaultAnswer(account);

    await refreshedFrom(account, before.accessTokenDigest);
    const rotated = await documentNow();

    expect((await vaultAnswer(account)).accessTokenExpiresAt).toBeGreaterThan(
      before.accessTokenExpiresAt ?? 0,
    );
    await expectSignedInFromVault(account);
    // Only the code exchange: no refresh grant left the WebView.
    expect(await tokenEndpointRequests(account.tokenEndpoint)).toBe(1);
    // The vault's token works, and the app's own client took it up.
    await waitForAppSync(account, rotated);
    await settleOnRooms(10_000);
  });

  it('starts signed in from the vault after a restart', async function (this: Mocha.Context) {
    this.timeout(420_000);
    const account = signedInAccount(this);
    await waitForDurableActiveAccount(account.userId);
    // Enough life left that a 401 below can't be the token expiring. A start that used the JS
    // copy would get one for the junk, then recover from the vault with no grant, so an unchanged
    // digest and a later 200 alone don't show which token it started from.
    await waitForVaultTokenLife(account, 40_000);
    const { accessTokenDigest: before } = await vaultAnswer(account);
    await overwriteJsAccessToken(account.userId);

    await restartApp();
    await recordRequests();
    await waitForRooms(90_000);
    await waitForAppSync(account, 0);

    expect((await vaultAnswer(account)).accessTokenDigest).toBe(before);
    expect(await homeserverRefusalsSince(account.baseUrl, 0)).toEqual([]);
    await expectSignedInFromVault(account);
    expect(await tokenEndpointRequests(account.tokenEndpoint)).toBe(0);
  });

  it('keeps everything when MAS ends the session, and moves the account to a new device', async function (this: Mocha.Context) {
    this.timeout(720_000);
    const account = signedInAccount(this);
    const databases = await accountDatabases(account.userId);
    const store = await deviceCryptoStore(account);
    // The native store's database and its wrapped key, which only the Keystore alias of that
    // store unwraps (`present`).
    expect(store).toEqual(expect.arrayContaining(NATIVE_CRYPTO_STORE));
    const expectUntouched = async (): Promise<void> => {
      const stored = await storedAccount();
      expect(stored.userId).toBe(account.userId);
      expect(stored.deviceId).toBe(account.deviceId);
      expect(stored.lineage).toBe(account.lineage);
      expect(await accountDatabases(account.userId)).toEqual(
        expect.arrayContaining(databases),
      );
      expect(await deviceCryptoStore(account)).toEqual(
        expect.arrayContaining(store),
      );
      expect(await nativeKeyStatus(account)).toBe('present');
    };
    await expectUntouched();

    await waitForVaultTokenLife(account, 15_000);
    const revoked = await documentNow();
    expect(await revokeSessionAtMas(account)).toBe(200);

    await browser.waitUntil(
      async () => new URL(await browser.getUrl()).searchParams.has('reauth'),
      {
        timeout: REFRESH_TIMEOUT_MS,
        interval: 2_000,
        timeoutMsg: 'the app never reached the re-auth page',
      },
    );
    expect(new URL(await browser.getUrl()).searchParams.has('device')).toBe(
      false,
    );
    // MAS answers 200 for a dead token too: this is what shows the revocation took.
    expect(
      (await homeserverRefusalsSince(account.baseUrl, revoked)).length,
    ).toBeGreaterThan(0);
    await expectUntouched();

    // The first sign-in finds the device without keys: it saves nothing and moves on.
    await signInOnProviderPage(provider as MasAccount);
    await browser.waitUntil(
      async () =>
        new URL(await browser.getUrl()).searchParams.get('device') === 'new',
      {
        timeout: 60_000,
        timeoutMsg: 'the device check never offered a new device',
      },
    );
    await expectUntouched();

    // Nothing is live to check for a key backup, so replacing the old device asks first.
    await signInOnProviderPage(provider as MasAccount);
    const replace = $('[data-testid="alert-confirm"]');
    await expect(replace).toBeDisplayed({ wait: 60_000 });
    const replaced = await documentNow();
    await replace.click();
    await settleOnRooms();

    const moved = await storedAccount();
    expect(moved.userId).toBe(account.userId);
    expect(moved.deviceId).not.toBe(account.deviceId);
    expect(moved.lineage).not.toBe(account.lineage);
    await expectSignedInFromVault(moved);
    await waitForAppSync(moved, replaced);
    expect(await vaultAnswer(account)).toEqual({ kind: 'gone' });
    expect(await deviceCryptoStore(moved)).toEqual(
      expect.arrayContaining(NATIVE_CRYPTO_STORE),
    );
    // The old device's native store goes in the background, its key file with it. Its
    // Keystore alias goes in the same plugin call (StoreKeys.delete), which a shell cannot
    // list.
    await browser.waitUntil(
      async () => (await deviceCryptoStore(account)).length === 0,
      {
        timeout: 30_000,
        timeoutMsg: "the old device's native store was never deleted",
      },
    );
    expect(await nativeKeyStatus(account)).toBe('absent');
  });

  it('gets admin access through a second sign-in, and closes back to Rooms', async function (this: Mocha.Context) {
    this.timeout(300_000);
    signedInAccount(this);
    const account = await storedAccount();
    await tap('[data-testid="open-settings"]');
    await tap('[data-testid="settings-nav-server"]');
    await tap('[data-testid="server-admin-switch"]');
    await tap('[data-testid="server-admin-sign-in-open"]');

    await signInOnProviderPage(
      provider as MasAccount,
      '[data-testid="server-admin-sign-in"]',
    );

    await expect($('[data-testid="server-admin-end-access"]')).toBeDisplayed({
      wait: 60_000,
    });
    expect(new URL(await browser.getUrl()).pathname).toBe('/admin');
    // The app stayed open behind the Custom Tab, so Close goes back through its own history.
    await tap('[data-testid="server-admin-close"]');
    await settleOnRooms(10_000);
    // The admin sign-in is separate: the account keeps its device and its own tokens.
    expect((await storedAccount()).deviceId).toBe(account.deviceId);
    await expectSignedInFromVault(account);
  });

  it('refuses an older build’s WASM session on native crypto, and opens no store', async function (this: Mocha.Context) {
    this.timeout(300_000);
    await resetApp();
    // The seed must land after the start's restore read the empty list, or it starts it.
    await signInPageShown();
    const older = await freshAccount('android-mas-wasm');
    const lineage = await seedAccountFromOlderBuild(
      older,
      await masTokenPair(older),
      'wasm',
    );
    const seeded = await storedAccount();
    expect(seeded.lineage).toBe(lineage);
    await waitForDurableActiveAccount(seeded.userId);

    await restartApp();

    // No migration between the backends (the mobile apps have no released users): the session
    // has to be signed in again.
    const recovery = $('[data-testid="app-startup-recovery"]');
    await expect(recovery).toBeDisplayed({ wait: 90_000 });
    expect(await recovery.getAttribute('data-recovery')).toBe('reauthenticate');
    expect(await deviceCryptoStore(seeded)).toEqual([]);
    expect(await nativeKeyStatus(seeded)).toBe('absent');
  });

  it('moves an older build’s tokens into the vault and refreshes them there', async function (this: Mocha.Context) {
    this.timeout(480_000);
    await resetApp();
    await signInPageShown();
    const older = await freshAccount('android-mas-upgrade');
    const pair = await masTokenPair(older);
    // The vault predates native crypto, so no build kept tokens in JS beside a native store: the
    // seeded record is native, as a WASM record would be refused (above), and its store
    // exists, as a missing one is refused too.
    const lineage = await seedAccountFromOlderBuild(older, pair, 'native');
    const seeded = await storedAccount();
    expect(seeded.lineage).toBe(lineage);
    expect(await jsStoreHasRefreshToken(seeded.userId)).toBe(true);
    expect(await vaultAnswer(seeded)).toEqual({ kind: 'gone' });
    expect(await deviceCryptoStore(seeded)).toEqual(
      expect.arrayContaining(NATIVE_CRYPTO_STORE),
    );
    await waitForDurableActiveAccount(seeded.userId);

    await restartApp();
    await recordRequests();
    await waitForRooms(90_000);

    // The vault answers for the seeded lineage. A slow start may already have rotated the
    // 60 s token, so the digest is not compared here.
    await expectSignedInFromVault(seeded);

    await refreshedFrom(seeded, accessTokenDigest(pair.accessToken));
    const rotated = await documentNow();
    await expectSignedInFromVault(seeded);
    await waitForAppSync(seeded, rotated);
    expect(await tokenEndpointRequests(seeded.tokenEndpoint)).toBe(0);
    expect((await storedAccount()).lineage).toBe(lineage);
    // The start opened the seeded device's native store and kept it.
    expect(await deviceCryptoStore(seeded)).toEqual(
      expect.arrayContaining(NATIVE_CRYPTO_STORE),
    );
    await settleOnRooms(10_000);
  });
});
