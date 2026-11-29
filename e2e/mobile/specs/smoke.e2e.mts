import { browser, expect } from '@wdio/globals';
import { resetApp } from '../support/session.mts';
import {
  accessToken,
  createRoom,
  registerUser,
  uniqueId,
} from '../support/matrix.mts';
import { login } from '../support/app.mts';
import {
  nativeCryptoBuild,
  nativeKeyStatus,
  REGISTRY_KEY,
} from '../support/mas.mts';

describe('mobile smoke', () => {
  beforeEach(resetApp);

  it('logs in, opens a room, sends a message and sees it arrive', async () => {
    const user = uniqueId('smoke');
    const pass = 'smoke-pass-123';
    await registerUser(user, pass);
    const roomName = `Smoke ${user}`;
    // Encrypted, so the send below goes through the build's crypto engine.
    await createRoom(await accessToken(user, pass), roomName, true);

    await login(user, pass);
    await $('[data-testid="rail-rooms"]').click();
    await $(
      `//button[contains(@class,"channel")][contains(.,"${roomName}")]`,
    ).click();
    const composer = $('[data-testid="composer-input"]');
    await expect(composer).toBeDisplayed();
    const body = `hello from ${user}`;
    if (browser.isIOS) {
      // XCUITest `keys` types natively, and an atom click gives WKWebView no keyboard
      // session: type through atoms.
      await composer.addValue(body);
    } else {
      await composer.click();
      await browser.keys(body);
    }
    // Enter inserts a newline on phones, so the send button sends.
    await $('[data-testid="composer-send"]').click();
    // The row itself (class token `msg`): `contains(@class,"msg")` also matches its
    // msg__* descendants, which strict `$` rejects.
    const row = $(
      `//*[contains(@class,"scroll")]//*[contains(concat(" ",normalize-space(@class)," ")," msg ")][contains(.,"${body}")]`,
    );
    await expect(row).toBeDisplayed({ wait: 20_000 });
    // Mirrors waitForSent: the local echo's `~` id is replaced by the server's `$` id.
    await browser.waitUntil(
      async () => ((await row.getAttribute('data-mid')) ?? '').startsWith('$'),
      { timeout: 20_000, timeoutMsg: 'message never reached the homeserver' },
    );

    // Every phone build is native unless it was built with the off switch.
    const native = !['0', 'false'].includes(
      process.env['TRINITY_NATIVE_CRYPTO'] ?? '',
    );
    expect(await nativeCryptoBuild()).toBe(native);
    if (!native) return;
    // Read here because `storedAccount` expects the OIDC fields a password account lacks.
    const account = await browser.execute(async (key: string) => {
      const { Preferences } = (
        window as unknown as {
          Capacitor: {
            Plugins: {
              Preferences: {
                get(options: { key: string }): Promise<{ value: string }>;
              };
            };
          };
        }
      ).Capacitor.Plugins;
      const { value } = await Preferences.get({ key });
      return (
        JSON.parse(value) as {
          accounts: {
            userId: string;
            deviceId: string;
            cryptoBackend?: string;
          }[];
        }
      ).accounts[0];
    }, REGISTRY_KEY);
    expect(account?.cryptoBackend).toBe('native');
    expect(account && (await nativeKeyStatus(account))).toBe('present');
  });
});
