import {
  devices,
  expect,
  test,
  testResourceId,
  type Page,
} from '../../../fixtures.mts';
import { apiLogin } from '../../../support/account.mts';
import {
  fillLabeledInput,
  homeserverSession,
  settleSignIn,
  webNavigate,
} from '../../../support/app.mts';
import type { AuthPlatform } from '../../../support/platform-contracts.mts';
import { codeAtMas, revokeAtMas } from '../../support/mas-admin.mts';
import {
  registerMasAdmin,
  signInWithMas,
  type MasAccount,
} from '../../support/mas.mts';
import {
  expectSheetAtBottomEdge,
  seedServerAdminOn,
  signInAsServerAdmin,
  toasts,
} from '../../support/server-admin.mts';

// Sign-up codes on a server that signs in through MAS, which keeps them and can't delete any.
// The stack's MAS asks for one at sign-up. Opt-in: see server-admin-mas.spec.mts.
const { mas } = homeserverSession();

const DAY_MS = 86_400_000;

const idOf = ({ user, serverName }: MasAccount) => `@${user}:${serverName}`;
const nameFor = (label: string) => `code-${label}-${testResourceId('run')}`;

const codeRow = (page: Page, code: string) =>
  page.getByTestId('server-admin-code').filter({ hasText: code });
const codeDialog = (page: Page) => page.getByTestId('server-admin-code-dialog');
const copyCode = (page: Page) => page.getByTestId('server-admin-code-copy');
const revokeCode = (page: Page) => page.getByTestId('server-admin-code-revoke');
const closeCode = (page: Page) => page.getByTestId('server-admin-code-close');
const newCode = (page: Page) => page.getByTestId('server-admin-codes-new');

/** Signs a new admin in to Trinity and to the area, at Sign-up codes. */
async function openCodesAsAdmin(
  page: Page,
  authPlatform: AuthPlatform,
): Promise<MasAccount> {
  const admin = await registerMasAdmin(mas!, nameFor('admin'));
  await seedServerAdminOn(page);
  await signInWithMas(page, authPlatform, admin);
  await openCodes(page, authPlatform, admin);
  return admin;
}

/** Loads the app anew, which ends an admin access, so this signs in to the area again. */
async function openCodes(
  page: Page,
  authPlatform: AuthPlatform,
  admin: MasAccount,
): Promise<void> {
  await page.goto(`/admin/codes?account=${encodeURIComponent(idOf(admin))}`);
  await signInAsServerAdmin(page, authPlatform, admin);
  await expect(newCode(page)).toBeVisible({ timeout: 60_000 });
}

/** Creates a code, unless told otherwise for one account and 7 days; its own dialog is then open. */
async function createCode(
  page: Page,
  limits?: { accounts: string; days: string },
): Promise<string> {
  await newCode(page).click();
  if (limits) {
    await choose(page, 'server-admin-new-code-accounts', limits.accounts);
    await choose(page, 'server-admin-new-code-days', limits.days);
  }
  await page.getByTestId('server-admin-new-code-submit').click();
  return (await page.getByTestId('server-admin-code-value').innerText()).trim();
}

/** From the open dialog of a code. */
async function revokeOpenCode(page: Page): Promise<void> {
  await revokeCode(page).click();
  await expect(
    page.getByRole('dialog', { name: 'Revoke this sign-up code?' }),
  ).toContainText('and so does its entry in the list.');
  await page.getByTestId('alert-confirm').click();
  await expect(toasts(page).getByText('The code was revoked.')).toBeVisible();
}

async function choose(
  page: Page,
  select: string,
  option: string,
): Promise<void> {
  await page.getByTestId(select).getByRole('combobox').click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** From Trinity's login page to MAS's sign-up, as far as handing in the code. */
async function signUp(
  page: Page,
  authPlatform: AuthPlatform,
  { hs, user, pass }: MasAccount,
  code: string,
): Promise<Page> {
  await webNavigate(page, '/login');
  await fillLabeledInput(page, 'Homeserver', hs);
  await page.getByText('Continue', { exact: true }).click();
  const provider = await authPlatform.waitForExternalPage(page, () =>
    page.getByTestId('oidc-register').click(),
  );
  // MAS 1.28.0 templates: pages/register/password.html, then
  // pages/register/steps/registration_token.html.
  await provider.locator('input[name="username"]').fill(user);
  await provider.locator('input[name="password"]').fill(pass);
  await provider.locator('input[name="password_confirm"]').fill(pass);
  await provider.getByRole('button', { name: 'Continue' }).click();
  await provider.locator('input[name="token"]').fill(code);
  await provider.getByRole('button', { name: 'Continue' }).click();
  return provider;
}

const newcomer = (label: string): MasAccount => {
  const user = nameFor(label);
  return { ...mas!, user, pass: `${user}-pass` };
};

test.describe('Sign-up codes through MAS', () => {
  test.skip(!mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('lets one person sign up with a code for one account', async ({
    page,
    authPlatform,
    request,
  }) => {
    await openCodesAsAdmin(page, authPlatform);
    await expect(page.getByTestId('server-admin-codes-note')).toHaveText(
      `Anyone who has a code can create an account on ${mas!.serverName} with it.`,
    );

    const code = await createCode(page);
    await expect(codeDialog(page)).toContainText('Not used yet, for 1 account');
    await closeCode(page).click();
    await expect(codeRow(page, code)).toContainText(
      'Not used yet, for 1 account',
    );

    const friend = newcomer('friend');
    const { page: friendPage } = await authPlatform.openIsolatedPage();
    const provider = await signUp(friendPage, authPlatform, friend, code);
    await provider.getByRole('button', { name: 'Skip' }).click();
    await provider.waitForURL(/\/consent\//);
    await provider.getByRole('button', { name: 'Continue' }).click();
    await settleSignIn(friendPage, 'skip-if-shown', 90_000);
    expect(
      (await apiLogin(request, mas!.hs, friend.user, friend.pass)).userId,
    ).toBe(idOf(friend));

    expect((await codeAtMas(request, mas!, code)).attributes).toMatchObject({
      times_used: 1,
      valid: false,
    });
    await page.getByTestId('server-admin-tab-users').click();
    await page.getByTestId('server-admin-tab-codes').click();
    await expect(codeRow(page, code)).toContainText('Used up');
    await expect(codeRow(page, code)).toContainText('1 of 1 account created');
  });

  test('gives a code the chosen limits', async ({
    page,
    authPlatform,
    request,
  }) => {
    await openCodesAsAdmin(page, authPlatform);

    const limited = await createCode(page, { accounts: '25', days: '30 days' });
    await expect(codeDialog(page)).toContainText(
      'Not used yet, for 25 accounts',
    );
    await closeCode(page).click();
    const { attributes } = await codeAtMas(request, mas!, limited);
    expect(attributes).toMatchObject({
      usage_limit: 25,
      times_used: 0,
      valid: true,
      revoked_at: null,
    });
    const lifetime =
      Date.parse(attributes.expires_at!) - Date.parse(attributes.created_at);
    expect(Math.abs(lifetime - 30 * DAY_MS)).toBeLessThan(60_000);

    const unlimited = await createCode(page, {
      accounts: 'No limit',
      days: 'No end',
    });
    await expect(codeDialog(page)).toContainText('Not used yet, no limit');
    expect(
      (await codeAtMas(request, mas!, unlimited)).attributes,
    ).toMatchObject({ usage_limit: null, expires_at: null, valid: true });
  });

  test('revokes a code, which stays in the list and lets nobody sign up', async ({
    page,
    authPlatform,
    request,
  }) => {
    const admin = await openCodesAsAdmin(page, authPlatform);
    const code = await createCode(page);
    await revokeOpenCode(page);
    await expect(codeRow(page, code)).toContainText('Revoked');

    const { attributes } = await codeAtMas(request, mas!, code);
    expect(attributes.valid).toBe(false);
    expect(attributes.revoked_at).not.toBeNull();
    const late = newcomer('late');
    const { page: latePage } = await authPlatform.openIsolatedPage();
    const provider = await signUp(latePage, authPlatform, late, code);
    await expect(provider.getByText('invalid', { exact: true })).toBeVisible();
    await expect(
      apiLogin(request, mas!.hs, late.user, late.pass),
    ).rejects.toThrow(/M_FORBIDDEN/);

    await openCodes(page, authPlatform, admin);
    await expect(codeRow(page, code)).toContainText('Revoked');
    await codeRow(page, code).click();
    await expect(codeDialog(page)).toContainText('Revoked');
    await expect(copyCode(page)).toHaveCount(0);
    await expect(revokeCode(page)).toHaveCount(0);
  });

  test('takes a code that somebody else revoked meanwhile as revoked', async ({
    page,
    authPlatform,
    request,
  }) => {
    await openCodesAsAdmin(page, authPlatform);
    const code = await createCode(page);
    await revokeAtMas(request, mas!, code);

    const refused = page.waitForResponse(
      /\/user-registration-tokens\/.*\/revoke$/,
    );
    await revokeOpenCode(page);

    expect((await refused).status()).toBe(400);
    await expect(codeRow(page, code)).toContainText('Revoked');
    await expect(page.getByTestId('server-admin-codes-error')).toHaveCount(0);
  });
});

test.describe('Sign-up codes through MAS on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('shows a code in a sheet that fits, and revokes it', async ({
    page,
    authPlatform,
  }) => {
    await openCodesAsAdmin(page, authPlatform);

    const code = await createCode(page);
    await expectSheetAtBottomEdge(page);
    for (const inSheet of [
      page.getByRole('dialog').getByTestId('dialog-surface'),
      copyCode(page),
      revokeCode(page),
      closeCode(page),
    ]) {
      await expect(inSheet).toBeInViewport({ ratio: 1 });
    }
    await revokeOpenCode(page);
    await expect(codeRow(page, code)).toContainText('Revoked');
  });
});
