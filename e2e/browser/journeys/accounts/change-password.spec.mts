import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

// Covers changing your own account password from Settings → Account: the form in the
// sheet of the "Change password" row drives AuthService.changePassword, which satisfies the homeserver's UIA password
// stage with the supplied current password. A wrong current password surfaces an
// inline error; a correct one changes the password server-side (proven by logging
// in again with the new one). Needs a Synapse homeserver (Docker); self-skips.
const session = homeserverSession();

/** The HTTP status a password login returns — 200 when the password is accepted. */
async function loginStatus(
  request: APIRequestContext,
  hs: string,
  user: string,
  pass: string,
): Promise<number> {
  const res = await request.post(`${hs}/_matrix/client/v3/login`, {
    data: {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user },
      password: pass,
    },
  });
  return res.status();
}

/** From /rooms, open the Change password sheet of Settings › Account. */
async function openPasswordSheet(page: Page): Promise<void> {
  await openSettingsSection(page, 'account');
  await page.getByTestId('change-password-open').click({ timeout: 15_000 });
  await expect(page.getByTestId('current-password')).toBeFocused();
}

test.describe('Change password', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('rejects a wrong current password, then changes it', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}p`;
    const user = `pw-user-${runId}`;
    const oldPass = `${user}-old-pass`;
    const newPass = `${user}-new-pass`;

    await registerUser(request, user, oldPass);
    await login(page, {
      available: true,
      hs,
      user,
      pass: oldPass,
    } as HomeserverSession);
    await openPasswordSheet(page);

    // A wrong current password fails the UIA stage and surfaces an inline error —
    // the new password is left filled (the form is not cleared on failure).
    await page.getByTestId('current-password').fill('definitely-wrong-pass');
    await page.getByTestId('new-password').fill(newPass);
    await page.getByTestId('confirm-password').fill(newPass);
    await page.getByTestId('change-password').click();
    await expect(page.getByTestId('account-error')).toContainText(
      'current password is incorrect',
      { timeout: 20_000 },
    );

    // Correct the current password and submit again — success toast, and the sheet is gone.
    await page.getByTestId('current-password').fill(oldPass);
    await page.getByTestId('change-password').click();
    await expect(
      // The toast names the account, since the answer can arrive after a switch.
      page
        .getByLabel('Notifications alt+T')
        .getByText(`Password changed for @${user}:`),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('current-password')).toHaveCount(0);
    await expect(page.getByTestId('change-password-open')).toBeFocused();

    // The change persisted server-side: the new password logs in, the old no longer.
    await expect
      .poll(() => loginStatus(request, hs, user, newPass), { timeout: 20_000 })
      .toBe(200);
    expect(await loginStatus(request, hs, user, oldPass)).toBe(403);
  });
});
