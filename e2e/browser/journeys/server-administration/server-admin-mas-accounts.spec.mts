import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import { apiLogin } from '../../../support/account.mts';
import { homeserverSession } from '../../../support/app.mts';
import type { AuthPlatform } from '../../../support/platform-contracts.mts';
import { MasServers } from '../../support/mas-admin.mts';
import {
  registerMasAdmin,
  registerMasUser,
  signInWithMas,
  type MasAccount,
} from '../../support/mas.mts';
import {
  seedServerAdminOn,
  signInAsServerAdmin,
  synapseSettled,
} from '../../support/server-admin.mts';

// Accounts on a server that signs in through MAS, which keeps them and tells Synapse of each
// change. So every result is read from both. Opt-in: see server-admin-mas.spec.mts.
const { mas } = homeserverSession();

const idOf = ({ user, serverName }: MasAccount) => `@${user}:${serverName}`;
const nameFor = (label: string) => `mas-${label}-${testResourceId('run')}`;

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const badges = (page: Page) => page.getByTestId('server-admin-item-badges');
const lockedSwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Locked' });
const suspendedSwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Suspended' });
const resetPassword = (page: Page) =>
  page.getByTestId('server-admin-user-reset');
const deactivate = (page: Page) =>
  page.getByTestId('server-admin-user-deactivate');
const reactivate = (page: Page) =>
  page.getByTestId('server-admin-user-reactivate');
const newAccount = (page: Page) => page.getByTestId('server-admin-users-new');
const unmanaged = (page: Page) => page.getByTestId('server-admin-unmanaged');
const userRow = (page: Page, account: MasAccount) =>
  page.getByTestId('server-admin-user').filter({ hasText: idOf(account) });
const confirm = (page: Page) => page.getByTestId('alert-confirm').click();

/** Signs a new admin in to Trinity and to the area, which opens at Users. */
async function openUsersAsAdmin(
  page: Page,
  authPlatform: AuthPlatform,
): Promise<MasAccount> {
  const admin = await registerMasAdmin(mas!, nameFor('admin'));
  await seedServerAdminOn(page);
  await signInWithMas(page, authPlatform, admin);
  await page.goto(`/admin/users?account=${encodeURIComponent(idOf(admin))}`);
  await signInAsServerAdmin(page, authPlatform, admin);
  await expect(heading(page)).toHaveText('Users', { timeout: 60_000 });
  return admin;
}

async function openPerson(page: Page, person: MasAccount): Promise<void> {
  await page.getByTestId('server-admin-users-search').fill(person.user);
  await userRow(page, person).click();
  await expect(heading(page)).toContainText(person.user);
}

async function typeNewPassword(page: Page, password: string): Promise<void> {
  await page.getByTestId('server-admin-new-password').fill(password);
  await page.getByTestId('server-admin-reset-submit').click();
}

async function createAccount(
  page: Page,
  { user, pass }: MasAccount,
): Promise<void> {
  await newAccount(page).click();
  await page.getByTestId('server-admin-new-username').fill(user);
  await page.getByTestId('server-admin-new-account-password').fill(pass);
  await page.getByTestId('server-admin-new-account-submit').click();
}

/** Nobody yet: an account for the journey to create. */
const unregistered = (label: string, pass?: string): MasAccount => {
  const user = nameFor(label);
  return { ...mas!, user, pass: pass ?? `${user}-pass` };
};

const signIn = (
  request: APIRequestContext,
  { hs, user }: MasAccount,
  pass: string,
) => apiLogin(request, hs, user, pass);

const onBoth = (state: { locked: boolean; deactivated: boolean }) => ({
  mas: state,
  synapse: state,
});

test.describe('Accounts through MAS', () => {
  test.skip(!mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('marks admins, and offers nothing on the admin’s own page', async ({
    page,
    authPlatform,
  }) => {
    const person = await registerMasUser(mas!, nameFor('plain'));
    const admin = await openUsersAsAdmin(page, authPlatform);
    const search = page.getByTestId('server-admin-users-search');

    await search.fill(person.user);
    await expect(userRow(page, person)).toBeVisible();
    await expect(userRow(page, person)).not.toContainText('Admin');
    await search.fill(admin.user);
    await expect(
      userRow(page, admin).getByText('Admin', { exact: true }),
    ).toBeVisible();

    await userRow(page, admin).click();
    await expect(page.getByTestId('server-admin-user-own')).toBeVisible();
    await expect(badges(page)).toHaveText('Admin');
    await expect(resetPassword(page)).toHaveCount(0);
    await expect(deactivate(page)).toHaveCount(0);
    await expect(lockedSwitch(page)).toHaveCount(0);
  });

  test('locks and unlocks a person at MAS and at Synapse', async ({
    page,
    authPlatform,
    request,
  }) => {
    const servers = await MasServers.create(request, mas!, nameFor('servers'));
    const person = await registerMasUser(mas!, nameFor('lock'));
    await openUsersAsAdmin(page, authPlatform);
    await openPerson(page, person);

    await lockedSwitch(page).click();
    await expect(page.getByTestId('alert-surface')).toContainText(
      'It can take two minutes to start.',
    );
    await confirm(page);
    await expect(lockedSwitch(page)).toBeChecked();
    await expect(badges(page)).toHaveText('Locked');
    expect(await servers.held(person)).toEqual(
      onBoth({ locked: true, deactivated: false }),
    );
    await expect(signIn(request, person, person.pass)).rejects.toThrow(
      /M_USER_LOCKED/,
    );

    await lockedSwitch(page).click();
    await confirm(page);
    await expect(lockedSwitch(page)).not.toBeChecked();
    expect(await servers.held(person)).toEqual(
      onBoth({ locked: false, deactivated: false }),
    );
    await signIn(request, person, person.pass);
  });

  test('resets a password, which signs the person out', async ({
    page,
    authPlatform,
    request,
  }) => {
    const person = await registerMasUser(mas!, nameFor('reset'));
    const before = await signIn(request, person, person.pass);
    const newPassword = `${person.user}-new-pass`;
    await openUsersAsAdmin(page, authPlatform);
    await openPerson(page, person);

    await resetPassword(page).click();
    await expect(
      page.getByTestId('server-admin-reset-sign-out').getByRole('checkbox'),
    ).toBeChecked();
    await typeNewPassword(page, newPassword);
    await expect(page.getByText('The password was reset.')).toBeVisible();

    const refused = await request.get(
      `${person.hs}/_matrix/client/v3/account/whoami`,
      { headers: before.headers },
    );
    expect(refused.status()).toBe(401);
    await expect(signIn(request, person, person.pass)).rejects.toThrow(
      /M_FORBIDDEN/,
    );

    // MAS would otherwise go on as the admin who signed in to Trinity.
    await page.context().clearCookies();
    await page.goto('/rooms');
    await signInWithMas(
      page,
      authPlatform,
      { ...person, pass: newPassword },
      'add',
    );
    await page.getByTestId('user-menu-trigger').click();
    await expect(
      page.getByTestId('account-row').filter({ hasText: idOf(person) }),
    ).toBeVisible();
  });

  test('creates, deactivates and reactivates an account', async ({
    page,
    authPlatform,
    request,
  }) => {
    // Leaves room for a Synapse that has only just started; see synapseSettled.
    test.setTimeout(300_000);
    const servers = await MasServers.create(request, mas!, nameFor('servers'));
    const person = unregistered('cycle');
    const newPassword = `${person.user}-new-pass`;
    await synapseSettled(request, servers.synapseToken);
    await openUsersAsAdmin(page, authPlatform);

    await createAccount(page, person);
    await expect(
      page.getByText('The account was created. Pass the user ID'),
    ).toBeVisible();
    await expect(heading(page)).toContainText(person.user);
    expect(await servers.held(person)).toEqual(
      onBoth({ locked: false, deactivated: false }),
    );
    expect((await signIn(request, person, person.pass)).userId).toBe(
      idOf(person),
    );

    await deactivate(page).click();
    await page.getByRole('textbox', { name: 'User ID' }).fill(idOf(person));
    await confirm(page);
    await expect(badges(page)).toHaveText('Deactivated');
    expect(await servers.held(person)).toEqual(
      onBoth({ locked: false, deactivated: true }),
    );
    expect((await servers.atSynapse(person)).erased).toBe(false);

    await reactivate(page).click();
    await typeNewPassword(page, newPassword);
    await expect(page.getByText('The account was reactivated.')).toBeVisible();
    await expect(deactivate(page)).toBeVisible();
    expect(await servers.held(person)).toEqual(
      onBoth({ locked: false, deactivated: false }),
    );
    expect((await signIn(request, person, newPassword)).userId).toBe(
      idOf(person),
    );
    await expect(signIn(request, person, person.pass)).rejects.toThrow(
      /M_FORBIDDEN/,
    );
  });

  test('says that a new account has no password when MAS finds it too weak', async ({
    page,
    authPlatform,
    request,
  }) => {
    const person = unregistered('weak', 'password');
    const goodPassword = `${person.user}-good-pass`;
    await openUsersAsAdmin(page, authPlatform);

    await createAccount(page, person);

    await expect(
      page.getByText(
        'The account was created, but your server refused the password as too weak.',
      ),
    ).toBeVisible();
    await expect(heading(page)).toContainText(person.user);
    await expect(
      page.getByText('The account was created. Pass the user ID'),
    ).toHaveCount(0);
    await expect(signIn(request, person, person.pass)).rejects.toThrow(
      /M_FORBIDDEN/,
    );

    await resetPassword(page).click();
    await typeNewPassword(page, goodPassword);
    await expect(page.getByText('The password was reset.')).toBeVisible();
    expect((await signIn(request, person, goodPassword)).userId).toBe(
      idOf(person),
    );
  });

  test('doesn’t claim a password that MAS failed to set, or may not have set', async ({
    page,
    authPlatform,
    request,
  }) => {
    const servers = await MasServers.create(request, mas!, nameFor('servers'));
    await openUsersAsAdmin(page, authPlatform);
    const setPassword = '**/api/admin/v1/users/*/set-password';

    const failed = unregistered('failed');
    await page.route(setPassword, (route) =>
      route.fulfill({
        status: 500,
        headers: { 'access-control-allow-origin': '*' },
        json: { errors: [{ title: 'Internal error' }] },
      }),
    );
    await createAccount(page, failed);
    await expect(
      page.getByText('The account was created but has no password yet'),
    ).toBeVisible();
    await expect(heading(page)).toContainText(failed.user);

    await page.unroute(setPassword);
    await page.route(setPassword, (route) => route.abort());
    const lost = unregistered('lost');
    // The message covers Back.
    await page.getByTestId('server-admin-tab-users').click();
    await createAccount(page, lost);
    await expect(
      page.getByText("It isn't certain whether the password was set"),
    ).toBeVisible();
    await expect(heading(page)).toContainText(lost.user);

    await expect(
      page.getByText('The account was created. Pass the user ID'),
    ).toHaveCount(0);
    for (const person of [failed, lost]) {
      expect(await servers.held(person)).toEqual(
        onBoth({ locked: false, deactivated: false }),
      );
      await expect(signIn(request, person, person.pass)).rejects.toThrow(
        /M_FORBIDDEN/,
      );
    }
  });

  test('says what it can’t manage while MAS’s admin interface can’t be reached', async ({
    page,
    authPlatform,
  }) => {
    const person = await registerMasUser(mas!, nameFor('blocked'));
    const masInterface = '**/api/admin/v1/**';
    await page.route(masInterface, (route) => route.abort());
    await openUsersAsAdmin(page, authPlatform);
    await expect(userRow(page, person)).toBeVisible();
    await expect(newAccount(page)).toHaveCount(0);

    await page.getByTestId('server-admin-tab-codes').click();
    await expect(unmanaged(page)).toBeVisible();

    await page.getByTestId('server-admin-tab-users').click();
    await openPerson(page, person);
    await expect(unmanaged(page)).toBeVisible();
    await expect(suspendedSwitch(page)).toBeVisible();
    await expect(page.getByTestId('server-admin-user-remove')).toBeVisible();
    await expect(lockedSwitch(page)).toHaveCount(0);
    await expect(resetPassword(page)).toHaveCount(0);
    await expect(deactivate(page)).toHaveCount(0);

    await page.unroute(masInterface);
    await page.getByTestId('server-admin-unmanaged-retry').click();
    await expect(resetPassword(page)).toBeVisible();
    await expect(deactivate(page)).toBeVisible();
    await expect(lockedSwitch(page)).toBeVisible();
    await expect(unmanaged(page)).toHaveCount(0);
    await page.getByTestId('server-admin-back').click();
    await expect(newAccount(page)).toBeVisible();
  });
});
