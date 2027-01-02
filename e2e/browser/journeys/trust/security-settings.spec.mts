import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { publishIdentityWithoutRecovery } from '../../../support/cross-signing.mts';
import { settleSurface } from '../../../support/surface-settle.mts';
import {
  closeSettings,
  openSettingsSection,
  openSystemStatusFromRooms,
} from '../../../support/journeys/navigation.mts';
import { formatAxeResults, runAxe } from '../../support/axe.mts';
import {
  freshAccount,
  setUpEncryption,
} from '../../support/encryption-journey.mts';
import { textOverrun } from '../../support/settings-layout.mts';

// Covers Settings → Security: the card that says whether messages are safe and offers the one
// next step, and the trust flows it opens. A new account's first device needs recovery set up
// (`needs-setup`) and has nothing to verify against yet; a second device of an account with
// recovery needs its key (`needs-recovery`). Fresh users keep the crypto state deterministic.
// Needs a homeserver (Docker); self-skips otherwise.
const session = homeserverSession();

interface TrustFaultWindow extends Window {
  ng: {
    getComponent(element: Element): {
      runtime: {
        adapter: {
          session: {
            trust: {
              health: {
                healthRuntime: {
                  cryptoPort: {
                    active(): {
                      crypto: {
                        isCrossSigningReady: () => Promise<boolean>;
                      } | null;
                    };
                  };
                  retryProjection(): void;
                };
              };
            };
          };
        };
      };
    };
  };
  restoreTrustRead?: () => void;
}

test.describe('Security settings', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('shows the encryption posture and launches recovery setup', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}sec`;
    const user = `sec-user-${runId}`;
    const pass = `${user}-pass`;

    await registerUser(request, user, pass);
    await login(page, { available: true, hs, user, pass } as HomeserverSession);

    await openSettingsSection(page, 'security');

    await expect(page.getByTestId('security-settings')).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId('security-session')).toBeVisible();
    await expect(page.getByTestId('security-backup')).toBeVisible();

    // The account has nothing to verify this device against yet, so the row offers nothing.
    await expect(page.getByTestId('security-session')).toContainText(
      'Not verified',
      { timeout: 15_000 },
    );
    await expect(page.getByTestId('security-verify')).toHaveCount(0);

    // Encryption needs setting up; the setup action routes to the setup flow.
    const setUp = page.getByTestId('security-setup');
    await expect(setUp).toBeVisible({ timeout: 20_000 });
    await setUp.click();
    // setUp() navigates with a `returnTo` query param, so the URL is
    // `/encryption/setup?returnTo=…` — don't anchor the match to the path end.
    await page.waitForURL(/\/encryption\/setup(\?|$)/, { timeout: 20_000 });
    // Settings closes, so the setup page is not left beneath it.
    await expect(page.getByTestId('security-settings')).toHaveCount(0);
  });

  test('keeps verification nested in the narrow settings surface', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}narrow-sec`;
    const user = `sec-user-${runId}`;
    const pass = `${user}-pass`;

    await page.setViewportSize({ width: 700, height: 760 });
    await registerUser(request, user, pass);
    await publishIdentityWithoutRecovery(request, hs, user, pass);
    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    const roomUrl = page.url();

    await openSettingsSection(page, 'security');
    const verify = page.getByTestId('security-verify-device');
    await expect(verify).toBeVisible({ timeout: 15_000 });
    await verify.click();

    const encryption = page.getByRole('dialog', { name: 'Verify device' });
    await expect(encryption).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(page).toHaveURL(roomUrl);

    // Below md the dialog is a sheet that slides up: wait for it to stop before pressing.
    await settleSurface(encryption);
    await encryption.getByTestId('dialog-close').click();
    await expect(encryption).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(page).toHaveURL(roomUrl);
    await expect(verify).toBeFocused();
  });

  test('labels failed Trust reads and recovers through the scoped action', async ({
    page,
    request,
  }, testInfo) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}trust-health`;
    const user = `trust-health-${runId}`;
    const pass = `${user}-pass`;

    await registerUser(request, user, pass);
    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openSettingsSection(page, 'security');
    await expect(page.getByTestId('security-setup')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('security-session')).toContainText(
      'Not verified',
    );
    await expect(page.getByTestId('security-reset-identity')).toBeVisible();

    await page.evaluate(() => {
      const target = window as unknown as TrustFaultWindow;
      const root = document.querySelector('trn-root');
      if (!root) throw new Error('Application root unavailable');
      const health =
        target.ng.getComponent(root).runtime.adapter.session.trust.health
          .healthRuntime;
      const crypto = health.cryptoPort.active().crypto;
      if (!crypto) throw new Error('Trust crypto unavailable');
      const read = crypto.isCrossSigningReady;
      target.restoreTrustRead = () => {
        crypto.isCrossSigningReady = read;
      };
      crypto.isCrossSigningReady = async () => {
        throw new Error('synthetic private Trust response');
      };
      health.retryProjection();
    });

    await expect(
      page.getByTestId('security-encryption-unavailable'),
    ).toContainText('last known status may be outdated');
    await expect(
      page.getByTestId('security-session-unavailable'),
    ).toBeVisible();
    await expect(page.getByTestId('security-setup')).toHaveCount(0);
    await expect(page.getByTestId('security-unlock')).toHaveCount(0);
    await expect(page.getByTestId('security-reset-identity')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close settings' }).click();
    await openSystemStatusFromRooms(page);
    const status = page.getByRole('dialog', { name: 'System status' });
    const problem = status
      .locator('article')
      .filter({ hasText: 'Encryption trust status is unavailable' });
    await expect(problem).toContainText(
      'Verification and recovery status may be out of date',
    );
    await testInfo.attach('trust-unavailable', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await page.evaluate(() => {
      const target = window as unknown as TrustFaultWindow;
      target.restoreTrustRead?.();
      delete target.restoreTrustRead;
    });
    await problem.getByRole('button', { name: 'Retry trust status' }).click();

    await expect(problem).toHaveCount(0);
    await status.getByRole('button', { name: 'Close' }).click();
    await openSettingsSection(page, 'security');
    await expect(
      page.getByTestId('security-encryption-unavailable'),
    ).toHaveCount(0);
    await expect(page.getByTestId('security-setup')).toBeVisible();
    await expect(page.getByTestId('security-session')).toContainText(
      'Not verified',
    );
    await testInfo.attach('trust-recovered', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  test('a new device offers the recovery key and verification as the alternative', async ({
    page,
    secondaryApp,
    request,
  }) => {
    test.slow();
    const { asSession, pass } = await freshAccount(
      request,
      session.hs as string,
      'sec-second',
    );
    await login(page, asSession);
    const recoveryKey = await setUpEncryption(page, pass);

    const device = await secondaryApp.launch();
    await login(device, asSession);
    await openSettingsSection(device, 'security');
    const card = device.getByTestId('security-encryption');
    await expect(card).toContainText('Finish setting up this device', {
      timeout: 30_000,
    });
    await expect(device.getByTestId('security-verify')).toContainText(
      'Instead of the recovery key',
    );
    await expect(device.getByTestId('security-backup-help')).toHaveText(
      'Enter your recovery key first.',
    );
    await expectAccessible(device);

    await device.getByTestId('security-unlock').click();
    await device.getByTestId('recovery-key-input').fill(recoveryKey);
    await device.getByTestId('unlock-submit').click();
    await expect(card).toContainText('Your messages are protected', {
      timeout: 60_000,
    });
    // The button that opened the key's dialog is gone: the page's heading has focus instead.
    await expect(device.getByTestId('security-unlock')).toHaveCount(0);
    await expect(
      device.getByRole('heading', { name: 'Security', level: 1 }),
    ).toBeFocused();
    await expect(device.locator('#security-key-backup-value')).toHaveText('On');
    await expectAccessible(device);
  });

  test('does not call an unreachable key backup switched off', async ({
    page,
    request,
  }) => {
    const { asSession, hs, user, pass } = await freshAccount(
      request,
      session.hs as string,
      'sec-backup',
    );
    await login(page, asSession);
    await setUpEncryption(page, pass);

    const backupVersion = '**/_matrix/client/v3/room_keys/version';
    await page.route(backupVersion, (route) => route.abort());
    await page.goto('/settings/security', { waitUntil: 'domcontentloaded' });
    const card = page.getByTestId('security-encryption');
    const backup = page.locator('#security-key-backup-value');
    await expect(card).toContainText('Your messages are protected', {
      timeout: 30_000,
    });
    await expect(backup).toHaveText('Not available');
    await expect(page.getByTestId('security-backup-help')).toHaveCount(0);

    await page.unroute(backupVersion);
    // New account data makes the app read the encryption status again.
    const api = await passwordLogin(request, hs, user, pass);
    const saved = await request.put(
      `${hs}/_matrix/client/v3/user/${encodeURIComponent(api.userId)}/account_data/m.direct`,
      {
        headers: { Authorization: `Bearer ${api.accessToken}` },
        data: {},
      },
    );
    expect(saved.ok()).toBe(true);
    await expect(backup).toHaveText('On', { timeout: 30_000 });
    await expect(card).toContainText('Your messages are protected');
  });

  test.describe('on a 320 px phone', () => {
    test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

    test('wraps every text at the largest text size, in Hungarian', async ({
      page,
      request,
    }) => {
      const { asSession } = await freshAccount(
        request,
        session.hs as string,
        'sec-wrap',
      );
      await login(page, asSession);
      await openSettingsSection(page, 'appearance');
      await page.getByTestId('language-select').getByRole('combobox').click();
      await page.getByRole('option', { name: 'Magyar', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'hu');
      await closeSettings(page);

      await openSettingsSection(page, 'security');
      // The most that the device's text size and the app's own reach together.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '250%';
      });
      await expect(page.locator('html')).toHaveCSS('font-size', '40px');
      await expect(page.getByTestId('security-setup')).toBeVisible({
        timeout: 20_000,
      });

      // The section slides in: measure it once it stands still.
      await settleSurface(page.getByTestId('settings-dialog'));
      const pane = page.getByTestId('settings-detail');
      await expect(pane.locator('.settings-layout__chips')).toHaveCount(0);
      for (const content of [
        page.getByRole('heading', { name: 'Biztonság', level: 1 }),
        page.getByTestId('security-settings'),
      ]) {
        expect(await textOverrun(content, pane)).toBeLessThan(1);
      }
    });
  });
});

/** No Axe violation in the open dialog, once nothing is fading any more. */
async function expectAccessible(page: Page): Promise<void> {
  await settleSurface(page.getByTestId('settings-dialog'));
  const scan = await runAxe(page);
  expect(formatAxeResults(scan.violations)).toEqual([]);
}
