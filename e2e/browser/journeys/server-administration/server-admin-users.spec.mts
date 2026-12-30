import {
  devices,
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import { apiLogin, type ApiUser } from '../../../support/account.mts';
import { homeserverSession } from '../../../support/app.mts';
import { describeFailure } from '../../../support/http-failure.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  freshAccount,
  type FreshAccount,
} from '../../support/encryption-journey.mts';
import {
  apiSession,
  isSuspended,
  openServerAdmin,
  registerServerAdmin,
  serverAccount,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';
import { createRoom } from '../../support/space-journey.mts';

const session = homeserverSession();

interface Person {
  readonly account: FreshAccount;
  readonly api: ApiUser;
  readonly name: string;
}

/** Someone on the server, whose name and ID both hold this test's run ID. */
async function seedPerson(
  request: APIRequestContext,
  label: string,
): Promise<Person> {
  const account = await freshAccount(request, session.hs!, label.toLowerCase());
  const api = await apiSession(request, account);
  const name = `${label} ${testResourceId('run')}`;
  await sendWithRetry('name an account', () =>
    request.put(
      `${session.hs}/_matrix/client/v3/profile/${encodeURIComponent(api.userId)}/displayname`,
      { headers: api.headers, data: { displayname: name } },
    ),
  );
  return { account, api, name };
}

/** Sign a person in once more, on a device with a name of its own. */
async function signInOn(
  request: APIRequestContext,
  { account }: Person,
  deviceName: string,
): Promise<ApiUser> {
  const device = await apiSession(request, account);
  const deviceId = (
    (await (await whoAmI(request, device)).json()) as { device_id: string }
  ).device_id;
  await sendWithRetry('name a device', () =>
    request.put(
      `${session.hs}/_matrix/client/v3/devices/${encodeURIComponent(deviceId)}`,
      { headers: device.headers, data: { display_name: deviceName } },
    ),
  );
  return device;
}

const whoAmI = (request: APIRequestContext, { headers }: ApiUser) =>
  request.get(`${session.hs}/_matrix/client/v3/account/whoami`, { headers });

/** Whether the server accepts this session or refuses it; any other answer says neither. */
async function isSignedIn(
  request: APIRequestContext,
  api: ApiUser,
): Promise<boolean> {
  const response = await whoAmI(request, api);
  if (response.ok()) return true;
  if (response.status() === 401) return false;
  throw new Error(await describeFailure('check a session', response));
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const search = (page: Page) => page.getByTestId('server-admin-users-search');
const rows = (page: Page) => page.getByTestId('server-admin-user');
const userRow = (page: Page, { api }: Person) =>
  rows(page).filter({ hasText: api.userId });
const accountSwitch = (page: Page, name: 'Suspended' | 'Locked') =>
  page.getByRole('switch', { name });
const badges = (page: Page) => page.getByTestId('server-admin-item-badges');
const deviceRow = (page: Page, deviceName: string) =>
  page.getByTestId('server-admin-user-device').filter({ hasText: deviceName });
const confirm = (page: Page) => page.getByTestId('alert-confirm').click();
const roomsRow = (page: Page) => page.getByTestId('server-admin-user-rooms');
const roomRows = (page: Page) => page.getByTestId('server-admin-user-room');

/** Open a person's page from the list of users. */
async function openUser(page: Page, person: Person): Promise<void> {
  await page.goto('/admin/users');
  await search(page).fill(person.name);
  await userRow(page, person).click();
  await expect(heading(page)).toHaveText(person.name);
}

test.describe('Users', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('finds a person among others, by name and by ID', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'find');
    const nina = await seedPerson(request, 'Nina');
    const oscar = await seedPerson(request, 'Oscar');
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');

    await search(page).fill(testResourceId('run'));
    await expect(userRow(page, nina)).toBeVisible();
    await expect(userRow(page, oscar)).toBeVisible();

    await search(page).fill(nina.name);
    await expect(rows(page)).toHaveCount(1);
    await expect(userRow(page, nina)).toContainText(nina.name);

    await search(page).fill(oscar.api.userId);
    await expect(userRow(page, oscar)).toBeVisible();
    await expect(rows(page)).toHaveCount(1);

    await search(page).fill(`@${oscar.account.user}:other.example`);
    await expect(page.getByTestId('server-admin-users-status')).toHaveText(
      'No users found',
    );
    await expect(rows(page)).toHaveCount(0);
  });

  test('suspends and locks a person, who stays in the list and can be unlocked', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'lock');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Quinn');
    const { userId } = person.api;
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);

    await accountSwitch(page, 'Suspended').click();
    await confirm(page);
    await expect(badges(page)).toHaveText('Suspended');
    await expect(accountSwitch(page, 'Suspended')).toBeChecked();
    expect(await serverAccount(request, adminApi, userId)).toMatchObject({
      suspended: true,
      locked: false,
    });

    await accountSwitch(page, 'Locked').click();
    await confirm(page);
    await expect(badges(page)).toContainText('Locked');
    await expect(accountSwitch(page, 'Locked')).toBeChecked();
    expect(await serverAccount(request, adminApi, userId)).toMatchObject({
      suspended: true,
      locked: true,
    });
    expect(await isSignedIn(request, person.api)).toBe(false);

    // Loaded anew, so the row and its badge are the server's answer, without the filter.
    await page.goto('/admin/users');
    await search(page).fill(person.name);
    await expect(userRow(page, person)).toContainText('Locked');
    await userRow(page, person).click();
    await accountSwitch(page, 'Locked').click();
    await confirm(page);
    await expect(accountSwitch(page, 'Locked')).not.toBeChecked();
    await expect(badges(page)).toHaveText('Suspended');
    expect(await serverAccount(request, adminApi, userId)).toMatchObject({
      suspended: true,
      locked: false,
    });
    expect(await isSignedIn(request, person.api)).toBe(true);
  });

  test('resets a password, which signs the person out', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'reset');
    const person = await seedPerson(request, 'Rosa');
    const { hs, user, pass } = person.account;
    const newPassword = `${user}-new-pass`;
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);
    expect(await isSignedIn(request, person.api)).toBe(true);

    await page.getByTestId('server-admin-user-reset').click();
    await page.getByTestId('server-admin-new-password').fill(newPassword);
    await page.getByTestId('server-admin-reset-submit').click();
    await expect(page.getByText('The password was reset.')).toBeVisible();
    await expect(page.getByTestId('server-admin-user-no-devices')).toHaveText(
      'No devices',
    );

    expect(await isSignedIn(request, person.api)).toBe(false);
    await expect(apiLogin(request, hs, user, pass)).rejects.toThrow(/403/);
    const renewed = await apiLogin(request, hs, user, newPassword);
    expect(renewed.userId).toBe(person.api.userId);
  });

  test('signs a person out of one device and leaves the other', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'device');
    const person = await seedPerson(request, 'Dana');
    const lost = await signInOn(request, person, 'Lost phone');
    const kept = await signInOn(request, person, 'Laptop');
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);

    await deviceRow(page, 'Lost phone').click();
    await confirm(page);
    await expect(deviceRow(page, 'Lost phone')).toHaveCount(0);
    await expect(deviceRow(page, 'Laptop')).toBeVisible();
    expect(await isSignedIn(request, lost)).toBe(false);
    expect(await isSignedIn(request, kept)).toBe(true);
  });

  test('deactivates a person only once their ID is typed', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'deactivate');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Gus');
    const other = await seedPerson(request, 'Stella');
    const { userId } = person.api;
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');
    await search(page).fill(testResourceId('run'));
    await userRow(page, person).click();

    const userIdField = page.getByRole('textbox', { name: 'User ID' });
    await page.getByTestId('server-admin-user-deactivate').click();
    await userIdField.fill(other.api.userId);
    await confirm(page);
    await expect(
      page.getByText("That didn't match. Nothing was changed."),
    ).toBeVisible();
    for (const { api } of [person, other]) {
      expect(await serverAccount(request, adminApi, api.userId)).toMatchObject({
        deactivated: false,
      });
      expect(await isSignedIn(request, api)).toBe(true);
    }

    await page.getByTestId('server-admin-user-deactivate').click();
    await userIdField.fill(userId);
    await confirm(page);
    await expect(badges(page)).toHaveText('Deactivated');
    await expect(page.getByRole('switch')).toHaveCount(0);
    expect(await serverAccount(request, adminApi, userId)).toMatchObject({
      deactivated: true,
    });
    expect(await isSignedIn(request, person.api)).toBe(false);

    await page.getByRole('button', { name: 'Back to Users' }).click();
    await expectHiddenWithoutFilter(page, person, other);
    // Once more with the list as the server answers it, not as the page kept it.
    await page.reload();
    await search(page).fill(testResourceId('run'));
    await expectHiddenWithoutFilter(page, person, other);
  });

  test('lists the rooms a person is in, and Back retraces from one of them', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'rooms');
    const person = await seedPerson(request, 'Rita');
    const names = ['Attic', 'Porch'].map(
      (label) => `${label} ${testResourceId('run')}`,
    );
    for (const name of names) {
      await createRoom(request, session.hs!, person.api, name);
    }
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);
    await expect(roomsRow(page)).toContainText('2');

    await roomsRow(page).click();
    await expect(heading(page)).toHaveText('Rooms');
    await expect(page.getByTestId('server-admin-user-rooms-count')).toHaveText(
      `${person.name} is in 2 rooms.`,
    );
    await expect(roomRows(page)).toHaveCount(2);
    for (const name of names) {
      await expect(roomRows(page).filter({ hasText: name })).toBeVisible();
    }

    await roomRows(page).filter({ hasText: names[1] }).click();
    await expect(heading(page)).toHaveText(names[1]!);
    await expect(page.getByTestId('server-admin-room-members')).toBeVisible();

    await page.getByTestId('server-admin-back').click();
    await expect(heading(page)).toHaveText('Rooms');
    await expect(roomRows(page)).toHaveCount(2);
    await expect(roomRows(page).filter({ hasText: names[1] })).toBeFocused();
    await page.getByTestId('server-admin-back').click();
    await expect(heading(page)).toHaveText(person.name);
    await expect(roomsRow(page)).toBeFocused();
  });

  test("offers no action on the admin's own account", async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'own');
    const adminApi = await apiSession(request, admin);
    const { userId } = adminApi;
    // In a room, so the page has its one row that leads on and changes nothing.
    await createRoom(
      request,
      session.hs!,
      adminApi,
      `Office ${testResourceId('run')}`,
    );
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');
    await search(page).fill(userId);
    await rows(page).filter({ hasText: userId }).click();

    await expect(page.getByTestId('server-admin-user-own')).toHaveText(
      'Manage your own account in Settings.',
    );
    const content = page.getByTestId('server-admin-user-page');
    await expect(
      content.getByTestId('server-admin-user-device').first(),
    ).toBeVisible();
    await expect(content.getByRole('switch')).toHaveCount(0);
    // One button, and it is that row.
    await expect(content.getByRole('button')).toHaveAttribute(
      'data-testid',
      'server-admin-user-rooms',
    );
  });
});

test.describe('Users on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('goes from the sections to a person, suspends them, and Back retraces each step', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Petra');
    const room = `Loft ${testResourceId('run')}`;
    await createRoom(request, session.hs!, person.api, room);
    await signInWithServerAdminOn(page, admin);

    await openServerAdmin(page, adminApi.userId);
    await expect(heading(page)).toHaveText('Server admin');
    await page.getByRole('button', { name: 'Users' }).click();
    await expect(heading(page)).toHaveText('Users');
    await search(page).fill(person.name);
    await userRow(page, person).click();
    await expect(heading(page)).toHaveText(person.name);

    await accountSwitch(page, 'Suspended').click();
    await confirm(page);
    await expect(badges(page)).toHaveText('Suspended');
    expect(await isSuspended(request, adminApi, person.api.userId)).toBe(true);

    await roomsRow(page).click();
    await expect(heading(page)).toHaveText('Rooms');
    await roomRows(page).filter({ hasText: room }).click();
    await expect(heading(page)).toHaveText(room);
    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText('Rooms');
    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText(person.name);

    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText('Users');
    await expect(search(page)).toHaveValue(person.name);
    await expect(userRow(page, person)).toBeVisible();
    await page.goBack();
    await expect(heading(page)).toHaveText('Server admin');
  });
});

/** The admin's own ID holds the run ID too, so theirs is one more row in each count. */
async function expectHiddenWithoutFilter(
  page: Page,
  person: Person,
  other: Person,
): Promise<void> {
  const showDeactivated = page.getByTestId('server-admin-users-deactivated');
  await expect(rows(page)).toHaveCount(2);
  await expect(userRow(page, other)).toBeVisible();

  await showDeactivated.click();
  await expect(rows(page)).toHaveCount(3);
  await expect(userRow(page, person)).toContainText('Deactivated');

  await showDeactivated.click();
  await expect(rows(page)).toHaveCount(2);
  await expect(userRow(page, other)).toBeVisible();
}
