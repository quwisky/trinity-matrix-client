import {
  devices,
  expect,
  test,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  waitForRooms,
} from '../../../support/app.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { freshAccount } from '../../support/encryption-journey.mts';
import { signInWithMas } from '../../support/mas.mts';
import { addAccountViaUi } from '../../support/multi-account-journey.mts';
import {
  apiSession,
  openServerAdmin,
  registerServerAdmin,
  seedServerAdminOn,
  signInWithServerAdminOn,
  turnOnServerAdmin,
} from '../../support/server-admin.mts';

const session = homeserverSession();

/** Open Settings › Server and check what it says about the only signed-in account. */
async function expectAdminState(page: Page, state: string): Promise<void> {
  await openSettingsSection(page, 'server');
  await expect(page.getByTestId('server-admin-state')).toHaveAttribute(
    'data-state',
    state,
    { timeout: 20_000 },
  );
}

test.describe('Server administration access', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('asks the server nothing until an ordinary user turns it on', async ({
    page,
  }) => {
    const adminRequests: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/_synapse/admin/v2/')) {
        adminRequests.push(pathname);
      }
    });
    await login(page, session);
    await openSettingsSection(page, 'server');

    // The section has asked the server everything it asks with the switch off.
    await expect(page.getByTestId('hs-software')).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByTestId('server-admin-switch').getByRole('switch'),
    ).not.toBeChecked();
    await expect(page.getByTestId('server-admin-state')).toHaveCount(0);
    expect(adminRequests).toEqual([]);

    await turnOnServerAdmin(page);

    await expect(page.getByTestId('server-admin-state')).toHaveAttribute(
      'data-state',
      'not-admin',
      { timeout: 20_000 },
    );
    expect(adminRequests).not.toEqual([]);
  });

  test('keeps focus on the page when it is turned off over its own area', async ({
    page,
  }) => {
    await login(page, session);
    await openSettingsSection(page, 'server');
    await turnOnServerAdmin(page);
    await page.goto('/admin');
    await backToSettings(page).click();

    await page.getByTestId('server-admin-switch').getByRole('switch').click();
    await expectRooms(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('settings-dialog')).toBeHidden();

    await expect(page.locator('body')).not.toBeFocused();
    await expect(page.locator(':focus')).toHaveCount(1);
  });

  test('recognises an admin of the server', async ({ page, request }) => {
    const admin = await registerServerAdmin(request, 'access');
    await signInWithServerAdminOn(page, admin);

    await expectAdminState(page, 'admin');
  });
});

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const picker = (page: Page) => page.getByTestId('server-admin-account-picker');

const backToSettings = (page: Page) =>
  page.getByTestId('server-admin-back-to-settings');

const seedAdmin = async (request: APIRequestContext, label: string) => {
  const account = await registerServerAdmin(request, label);
  return { account, userId: (await apiSession(request, account)).userId };
};

/** From any section, open the first user listed. */
async function openAnyUser(page: Page): Promise<void> {
  await page.getByTestId('server-admin-tab-users').click();
  await page.getByTestId('server-admin-user').first().click();
  await expect(page.getByTestId('server-admin-item-id')).toBeVisible();
}

async function pickAccount(page: Page, userId: string): Promise<void> {
  await picker(page).click();
  await page
    .getByTestId('server-admin-account-option')
    .filter({ hasText: userId })
    .click();
}

/** Open the area for `userId` from Settings › Server, already open over the page. */
async function openFromSettings(page: Page, userId: string): Promise<void> {
  await page
    .locator(`[data-testid="server-block"][data-account="${userId}"]`)
    .getByTestId('server-admin-open')
    .click();
  await expect(page.getByTestId('settings-dialog')).toBeHidden();
}

const expectActingAs = (page: Page, userId: string) =>
  expect(page).toHaveURL(
    ({ pathname, searchParams }) =>
      pathname.startsWith('/admin') && searchParams.get('account') === userId,
  );

const expectRooms = (page: Page) =>
  expect(page).toHaveURL(({ pathname }) => pathname.startsWith('/rooms'));

test.describe('Changing the account of the server administration area', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('leaves nothing of the previous account behind, from the picker or from Settings', async ({
    page,
    request,
  }) => {
    const first = await seedAdmin(request, 'first');
    const second = await seedAdmin(request, 'second');
    await signInWithServerAdminOn(page, first.account);
    const { hs, user, pass } = second.account;
    await addAccountViaUi(page, hs!, user!, pass!);
    let senders = new Set<string>();
    page.on('request', (sent) => {
      if (new URL(sent.url()).pathname.startsWith('/_synapse/admin/')) {
        senders.add(sent.headers()['authorization']);
      }
    });

    await openServerAdmin(page, first.userId);
    await expect(picker(page)).toContainText(first.userId);
    senders = new Set();
    await openAnyUser(page);
    const sentAsFirst = [...senders];
    expect(sentAsFirst).toHaveLength(1);

    senders = new Set();
    await pickAccount(page, second.userId);
    await expectActingAs(page, second.userId);
    await expect(heading(page)).toHaveText('Users');
    await openAnyUser(page);
    expect(senders.size).toBe(1);
    expect([...senders]).not.toEqual(sentAsFirst);
    await page.goBack();
    await expect(heading(page)).toHaveText('Users');
    await page.goBack();
    await expectRooms(page);

    await openServerAdmin(page, first.userId);
    await openAnyUser(page);
    // The first account is no longer an admin, which Trinity learns when it starts again.
    await page.route('**/_synapse/admin/**', async (route) => {
      if (route.request().headers()['authorization'] !== sentAsFirst[0]) {
        return route.continue();
      }
      return route.fulfill({
        status: 403,
        headers: { 'access-control-allow-origin': '*' },
        json: { errcode: 'M_FORBIDDEN', error: 'You are not a server admin' },
      });
    });
    await page.reload();
    await expect(picker(page)).toHaveCount(1);
    await backToSettings(page).click();
    await openFromSettings(page, second.userId);
    await expectActingAs(page, second.userId);
    await expect(heading(page)).toHaveText('Reports');
    await page.getByTestId('server-admin-close').click();
    await expectRooms(page);
  });
});

test.describe('Changing the account of the server administration area on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('changes from an account that is no admin, on the page or through Settings', async ({
    page,
    request,
  }) => {
    const admin = await seedAdmin(request, 'phone');
    const ordinary = await freshAccount(request, session.hs!, 'ordinary');
    const { userId: ordinaryId } = await apiSession(request, ordinary);
    await signInWithServerAdminOn(page, admin.account);
    await addAccountViaUi(page, ordinary.hs, ordinary.user, ordinary.pass);
    const ordinaryArea = `/admin/users?account=${encodeURIComponent(ordinaryId)}`;

    await page.goto(ordinaryArea);
    await expect(page.getByTestId('server-admin-message')).toHaveAttribute(
      'data-state',
      'not-admin',
      { timeout: 20_000 },
    );
    await expect(backToSettings(page)).toBeVisible();
    await expect(picker(page)).toBeInViewport({ ratio: 1 });
    await pickAccount(page, admin.userId);
    await expect(heading(page)).toHaveText('Users');
    await expectActingAs(page, admin.userId);
    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText('Server admin');
    await expectActingAs(page, admin.userId);

    await page.goto('/rooms');
    await waitForRooms(page);
    await page.goto(ordinaryArea);
    await backToSettings(page).click();
    await openFromSettings(page, admin.userId);
    await expect(heading(page)).toHaveText('Server admin');
    await expectActingAs(page, admin.userId);
    await page.goBack();
    await expectRooms(page);
  });
});

test.describe('Server administration access through MAS', () => {
  test.skip(!session.mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('says that admin access needs a separate sign-in', async ({
    page,
    authPlatform,
  }) => {
    if (!session.mas) return;
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, session.mas);

    await expectAdminState(page, 'separate-sign-in');
  });
});
