import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { apiLogin, registerUser } from '../../../support/account.mts';
import { addUnsignedSession } from '../../../support/cross-signing.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { settleSurface } from '../../../support/surface-settle.mts';
import {
  answerUiaIfAsked,
  freshAccount,
  setUpEncryption,
  type FreshAccount,
} from '../../support/encryption-journey.mts';
import { sidewaysScroll, textOverrun } from '../../support/settings-layout.mts';

// Settings → Devices acting on another device of the same account: the unit specs mock the
// devices service, so only this proves that the rename, the sign-out (with the password UIA a
// real homeserver demands) and the verification request reach the server.
const session = homeserverSession();

const deviceRow = (page: Page, deviceId: string): Locator =>
  page.locator(`[data-testid="device-row"][data-device-id="${deviceId}"]`);

const deviceSheet = (page: Page, name: string): Locator =>
  page.getByRole('dialog', { name, exact: true });

/** Sign in on the page, and add one more device of the same account named `deviceName`. */
async function signInBesideDevice(
  page: Page,
  request: APIRequestContext,
  prefix: string,
  deviceName: string,
): Promise<{ account: FreshAccount; deviceId: string }> {
  const account = await freshAccount(request, session.hs as string, prefix);
  const deviceId = await addUnsignedSession(
    request,
    account.hs,
    account.user,
    account.pass,
    deviceName,
  );
  await login(page, account.asSession);
  return { account, deviceId };
}

test.describe('Device management', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('renames another device and signs it out', async ({ page, request }) => {
    const hs = session.hs as string;
    const user = `devices-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);
    const other = await apiLogin(request, hs, user, pass);
    const whoAmI = () =>
      request.get(`${hs}/_matrix/client/v3/account/whoami`, {
        headers: other.headers,
      });
    const who = await whoAmI();
    expect(who.ok()).toBe(true);
    const otherId = (await who.json()).device_id as string;

    await login(page, { available: true, hs, user, pass });
    await openSettingsSection(page, 'devices');
    const row = deviceRow(page, otherId);
    await expect(page.getByTestId('devices-check').locator(row)).toBeVisible({
      timeout: 30_000,
    });

    const newName = `Renamed ${testResourceId('device')}`;
    await row.click();
    await page.getByTestId('rename-device').click();
    const rename = page.locator('trn-alert-dialog', {
      hasText: 'Rename device',
    });
    await rename.getByPlaceholder('Device name').fill(newName);
    await rename.getByRole('button', { name: 'Save' }).click();

    await expect(row).toContainText(newName, { timeout: 30_000 });
    await expect(row).toBeFocused();
    await expect
      .poll(async () => {
        const res = await request.get(
          `${hs}/_matrix/client/v3/devices/${encodeURIComponent(otherId)}`,
          { headers: other.headers },
        );
        return (await res.json()).display_name as string;
      })
      .toBe(newName);

    await row.click();
    await deviceSheet(page, newName).getByTestId('remove-device').click();
    await page
      .locator('trn-alert-dialog', { hasText: 'Sign out device' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await answerUiaIfAsked(page, pass, () =>
      row.waitFor({ state: 'detached', timeout: 30_000 }),
    );

    await expect(row).toHaveCount(0, { timeout: 30_000 });
    await expect(
      page.getByRole('heading', { name: 'Devices', level: 1 }),
    ).toBeFocused();
    // The signed-out device's own token is the server's verdict: it no longer works.
    await expect.poll(async () => (await whoAmI()).status()).toBe(401);
    // This device was not the one signed out.
    await expect(
      page.getByTestId('devices-this').getByTestId('device-row'),
    ).toBeVisible();
  });

  test('verifies the device that was pressed', async ({ page, request }) => {
    test.slow();
    const account = await freshAccount(
      request,
      session.hs as string,
      'devices-verify',
    );
    await login(page, account.asSession);
    await setUpEncryption(page, account.pass);
    const addDevice = (name: string) =>
      addUnsignedSession(request, account.hs, account.user, account.pass, name);
    const phoneId = await addDevice('Old phone');
    const tabletId = await addDevice('Kitchen tablet');

    await openSettingsSection(page, 'devices');
    const toCheck = page.getByTestId('devices-check');
    await expect(toCheck.locator(deviceRow(page, phoneId))).toBeVisible({
      timeout: 30_000,
    });
    await toCheck.locator(deviceRow(page, tabletId)).click();
    await page.getByTestId('device-verify').click();

    const sent = page.waitForRequest((candidate) =>
      candidate.url().includes('/sendToDevice/m.key.verification.request/'),
    );
    await page.getByRole('button', { name: 'Start verification' }).click();
    const { messages } = (await sent).postDataJSON() as {
      messages: Record<string, Record<string, unknown>>;
    };
    expect(Object.values(messages).flatMap(Object.keys)).toEqual([tabletId]);
    await expect(page.getByTestId('verify-session')).toHaveCount(0);
  });

  test("Escape in a device's sheet closes only the sheet", async ({
    page,
    request,
  }) => {
    const { deviceId } = await signInBesideDevice(
      page,
      request,
      'devices-escape',
      'Old phone',
    );
    await openSettingsSection(page, 'devices');
    const row = deviceRow(page, deviceId);
    const sheet = deviceSheet(page, 'Old phone');

    await row.press('Enter', { timeout: 30_000 });
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(row).toBeFocused();

    // A question asked from the sheet gives focus back to the row as well.
    for (const [action, question] of [
      ['rename-device', 'Rename device'],
      ['remove-device', 'Sign out device'],
    ] as const) {
      await row.press('Enter');
      await sheet.getByTestId(action).press('Enter');
      const prompt = page.locator('trn-alert-dialog', { hasText: question });
      await expect(prompt).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(prompt).toHaveCount(0);
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      await expect(row, question).toBeFocused();
    }
  });

  test.describe('on a 390 px phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('shows why a rename far down a long list was refused', async ({
      page,
      request,
    }) => {
      const account = await freshAccount(
        request,
        session.hs as string,
        'devices-refused',
      );
      const spareIds = Array.from(
        { length: 20 },
        (_, index) => `SPARE${index}`,
      );
      await page.route(/\/_matrix\/client\/v3\/devices$/, async (route) => {
        const response = await route.fetch();
        const { devices } = (await response.json()) as { devices: object[] };
        const spares = spareIds.map((id, index) => ({
          device_id: id,
          display_name: `Spare ${index}`,
          last_seen_ts: Date.UTC(2026, 0, 28 - index),
        }));
        await route.fulfill({
          response,
          json: { devices: [...devices, ...spares] },
        });
      });
      await page.route(/\/_matrix\/client\/v3\/devices\/SPARE/, (route) =>
        route.fulfill({
          status: 403,
          json: { errcode: 'M_FORBIDDEN', error: 'Refused' },
        }),
      );
      await login(page, account.asSession);
      await page.goto('/settings/devices');

      const top = page.getByTestId('devices-this');
      const row = deviceRow(page, spareIds.at(-1)!);
      await row.click({ timeout: 30_000 });
      await expect(top).not.toBeInViewport();
      await page.getByTestId('rename-device').click();
      const rename = page.locator('trn-alert-dialog', {
        hasText: 'Rename device',
      });
      await rename.getByPlaceholder('Device name').fill('Attic tablet');
      await rename.getByRole('button', { name: 'Save' }).click();

      await expect(row).toBeFocused();
      const message = page.locator('trn-devices-section').getByRole('alert');
      await expect(message).toBeInViewport({ ratio: 1 });
      // In the viewport, but not behind the chips that stay at the top of the page.
      const isOnTop = await message.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      });
      expect(isOnTop).toBe(true);
    });
  });

  test.describe('on a 320 px phone', () => {
    test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

    test('wraps a long device name at the largest text size', async ({
      page,
      request,
    }) => {
      const name = 'longname'.repeat(13).slice(0, 100);
      const { deviceId } = await signInBesideDevice(
        page,
        request,
        'devices-wrap',
        name,
      );
      // The page, not the web dialog: what a phone app shows.
      await page.goto('/settings/devices');
      const row = deviceRow(page, deviceId);
      // The app sets its own text size while it starts.
      await expect(row).toContainText(name, { timeout: 30_000 });
      // The most that the device's text size and the app's own reach together.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '250%';
      });
      await expect(page.locator('html')).toHaveCSS('font-size', '40px');

      const pane = page.getByTestId('settings-detail');
      await settleSurface(row);
      // Not the chips, which scroll sideways on purpose. A group clips a row that is too wide.
      const sidewaysOverflow = await pane.evaluate((el) =>
        Math.max(
          ...[el, ...el.querySelectorAll('[trnInsetGroup]')].map(
            ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
          ),
        ),
      );
      expect(sidewaysOverflow).toBeLessThanOrEqual(1);
      expect(await textOverrun(row, pane)).toBeLessThan(1);

      await row.click();
      const surface = page
        .locator('trn-device-sheet')
        .getByTestId('dialog-surface');
      const signOut = surface.getByTestId('remove-device');
      await settleSurface(signOut);
      // It opens at its top, with the details in sight.
      await expect(surface.getByRole('paragraph').first()).toBeInViewport();
      await signOut.scrollIntoViewIfNeeded();
      await expect(signOut).toBeInViewport({ ratio: 1 });
      expect(await sidewaysScroll(surface)).toBeLessThanOrEqual(1);
      expect(
        await textOverrun(surface.getByText(name).first(), surface),
      ).toBeLessThan(1);
    });
  });
});
