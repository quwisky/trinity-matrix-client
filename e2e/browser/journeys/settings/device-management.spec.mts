import { expect, test, testResourceId } from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { apiLogin, registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { answerUiaIfAsked } from '../../support/encryption-journey.mts';

// Settings → Devices acting on another session of the same account: the unit specs mock the
// devices service, so only this proves the rename and the sign-out (with the password UIA a
// real homeserver demands) reach the server.
const session = homeserverSession();

test.describe('Device management', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('renames another session and signs it out', async ({
    page,
    request,
  }) => {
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
    const row = page
      .locator('trn-devices-section')
      .getByTestId('device-row')
      .filter({ hasText: otherId });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row.getByText('This device')).toHaveCount(0);

    const newName = `Renamed ${testResourceId('device')}`;
    await row.getByTestId('rename-device').click();
    const rename = page.locator('trn-alert-dialog', {
      hasText: 'Rename device',
    });
    await rename.getByPlaceholder('Device name').fill(newName);
    await rename.getByRole('button', { name: 'Save' }).click();

    await expect(row).toContainText(newName, { timeout: 30_000 });
    await expect
      .poll(async () => {
        const res = await request.get(
          `${hs}/_matrix/client/v3/devices/${encodeURIComponent(otherId)}`,
          { headers: other.headers },
        );
        return (await res.json()).display_name as string;
      })
      .toBe(newName);

    await row.getByRole('button', { name: `Sign out ${newName}` }).click();
    await page
      .locator('trn-alert-dialog', { hasText: 'Sign out device' })
      .getByRole('button', { name: 'Sign out' })
      .click();
    await answerUiaIfAsked(page, pass, () =>
      row.waitFor({ state: 'detached', timeout: 30_000 }),
    );

    await expect(row).toHaveCount(0, { timeout: 30_000 });
    // The signed-out session's own token is the server's verdict: it no longer works.
    await expect.poll(async () => (await whoAmI()).status()).toBe(401);
    // This device was not the one signed out.
    await expect(
      page.locator('trn-devices-section').getByText('This device'),
    ).toBeVisible();
  });
});
