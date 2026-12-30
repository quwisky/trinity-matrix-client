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
  type HomeserverSession,
} from '../../../support/app.mts';
import { SECONDARY_TLS } from '../../../support/homeserver/start.mjs';
import {
  expectSheetAtBottomEdge,
  reachSecondServer,
  registerServerAdmin,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';

const session = homeserverSession();
/** From the second Tuwunel's configuration file; Synapse has no such code. */
const CONFIGURED_CODE = 'trinity-e2e-configured-code';

const codeRow = (page: Page, code: string) =>
  page.getByTestId('server-admin-code').filter({ hasText: code });
const codeDialog = (page: Page) => page.getByTestId('server-admin-code-dialog');
const copyCode = (page: Page) => page.getByTestId('server-admin-code-copy');
const closeCode = (page: Page) => page.getByTestId('server-admin-code-close');

// The second server asks for a code at sign-up; the first lets anyone in.
test.describe('Sign-up codes', () => {
  test.skip(!session.secondary, 'needs the second homeserver');

  test('lets one person sign up with a code for one account', async ({
    page,
    request,
    authPlatform,
  }) => {
    const { hs, serverName } = session.secondary!;
    const admin = await registerServerAdmin(request, 'codes', 'secondary');
    await openCodesOnSecondServer(page, admin);

    const code = await createCode(page);
    await expect(codeDialog(page)).toContainText('Not used yet, for 1 account');
    await copyCode(page).click();
    await expect(page.getByText('Code copied')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      code,
    );
    await closeCode(page).click();
    await expect(codeRow(page, code)).toContainText(
      'Not used yet, for 1 account',
    );
    // Not sooner: it says the same until the page has shown what the server asks for.
    await expect(page.getByTestId('server-admin-codes-note')).toHaveText(
      `Anyone who has a code can create an account on ${serverName} with it.`,
    );

    const friend = newcomer('friend');
    const { page: friendPage } = await authPlatform.openIsolatedPage();
    await signUp(friendPage, friend, code);
    await friendPage.waitForURL('**/encryption/setup', { timeout: 60_000 });
    expect((await apiLogin(request, hs, friend.user, friend.pass)).userId).toBe(
      `@${friend.user}:${serverName}`,
    );

    const late = newcomer('late');
    const { page: latePage } = await authPlatform.openIsolatedPage();
    await signUp(latePage, late, code);
    await expectCodeRefused(latePage);
    await expect(apiLogin(request, hs, late.user, late.pass)).rejects.toThrow(
      /403/,
    );

    await page.reload();
    if (session.kind === 'synapse') {
      await expect(codeRow(page, code)).toContainText('Used up');
      await expect(codeRow(page, code)).toContainText('1 of 1 account created');
    } else {
      // Tuwunel drops a used-up code. The configured one shows that the list has loaded.
      await expect(codeRow(page, CONFIGURED_CODE)).toBeVisible();
      await expect(codeRow(page, code)).toHaveCount(0);
    }
  });

  test('deletes a code, which then lets nobody sign up', async ({
    page,
    request,
    authPlatform,
  }) => {
    const { hs } = session.secondary!;
    const admin = await registerServerAdmin(
      request,
      'delete-code',
      'secondary',
    );
    await openCodesOnSecondServer(page, admin);
    const code = await createCode(page);
    await closeCode(page).click();
    await expect(codeRow(page, code)).toBeVisible();

    await codeRow(page, code).click();
    await deleteOpenCode(page);
    await expect(page.getByText('The code was deleted.')).toBeVisible();
    await expect(codeRow(page, code)).toHaveCount(0);

    const late = newcomer('deleted-code');
    const { page: latePage } = await authPlatform.openIsolatedPage();
    await signUp(latePage, late, code);
    await expectCodeRefused(latePage);
    await expect(apiLogin(request, hs, late.user, late.pass)).rejects.toThrow(
      /403/,
    );
  });

  test("keeps a code that is set in the server's configuration file", async ({
    page,
    request,
  }) => {
    test.skip(
      session.kind === 'synapse',
      'Synapse has no code in its configuration file',
    );
    const admin = await registerServerAdmin(
      request,
      'configured-code',
      'secondary',
    );
    await openCodesOnSecondServer(page, admin);

    await codeRow(page, CONFIGURED_CODE).click();
    await deleteOpenCode(page);
    await expect(page.getByTestId('server-admin-codes-error')).toHaveText(
      "Your server doesn't allow deleting this code. It may be set in the server's configuration file.",
    );
    await page.reload();
    await expect(codeRow(page, CONFIGURED_CODE)).toBeVisible();
  });
});

test.describe('Sign-up codes on a server that asks for none', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('says that codes make no difference there', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'open-sign-up');
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/codes');

    await expect(page.getByTestId('server-admin-codes-note')).toHaveText(
      'Anyone can sign up on this server without a code, so codes make no difference here.',
    );
  });
});

test.describe('Sign-up codes on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.secondary, 'needs the second homeserver');

  test('shows a new code in a sheet that fits', async ({ page, request }) => {
    const admin = await registerServerAdmin(request, 'phone-code', 'secondary');
    await openCodesOnSecondServer(page, admin);

    const code = await createCode(page);
    await expectSheetAtBottomEdge(page);
    await expect(
      page.getByRole('dialog').getByTestId('dialog-surface'),
    ).toBeInViewport({ ratio: 1 });
    await expect(copyCode(page)).toBeInViewport({ ratio: 1 });
    await copyCode(page).click();
    await expect(page.getByText('Code copied')).toBeVisible();

    await expect(closeCode(page)).toBeInViewport({ ratio: 1 });
    await closeCode(page).click();
    await expect(codeDialog(page)).toHaveCount(0);
    await expect(codeRow(page, code)).toBeVisible();
  });
});

/** Returns once the server has said what signing up asks for. */
async function openCodesOnSecondServer(
  page: Page,
  admin: HomeserverSession,
): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await reachSecondServer(page);
  await signInWithServerAdminOn(page, { ...admin, hs: SECONDARY_TLS });
  const signUpQuestion = page.waitForResponse(
    (response) =>
      response.url().endsWith('/_matrix/client/v3/register') &&
      response.request().method() === 'POST',
  );
  await page.goto('/admin/codes');
  await (await signUpQuestion).finished();
}

/** Create a code with the limits the dialog begins with; its own dialog is then open. */
async function createCode(page: Page): Promise<string> {
  await page.getByTestId('server-admin-codes-new').click();
  await page.getByTestId('server-admin-new-code-submit').click();
  return (await page.getByTestId('server-admin-code-value').innerText()).trim();
}

async function deleteOpenCode(page: Page): Promise<void> {
  await page.getByTestId('server-admin-code-delete').click();
  await expect(
    page.getByRole('dialog', { name: 'Delete this sign-up code?' }),
  ).toContainText('Accounts already created with it stay.');
  await page.getByTestId('alert-confirm').click();
}

interface Newcomer {
  readonly user: string;
  readonly pass: string;
}

function newcomer(label: string): Newcomer {
  const user = `${label}-${testResourceId('run')}`;
  return { user, pass: `${user}-pass` };
}

/** Sign up on the second server as far as handing in the code. */
async function signUp(
  page: Page,
  { user, pass }: Newcomer,
  code: string,
): Promise<void> {
  await reachSecondServer(page);
  await page.goto(`/register?homeserver=${encodeURIComponent(SECONDARY_TLS)}`);
  await fillLabeledInput(page, 'Username', user);
  await fillLabeledInput(page, 'Password', pass);
  await fillLabeledInput(page, 'Confirm password', pass);
  await page.getByTestId('register-submit').click();
  await fillLabeledInput(page, 'Registration token', code);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
}

/** The server says why, and the person can enter another code. */
async function expectCodeRefused(page: Page): Promise<void> {
  await expect(page.getByRole('alert')).toHaveText(
    /^\s*Invalid registration token/,
  );
  await expect(page.getByLabel('Registration token')).toBeVisible();
}
