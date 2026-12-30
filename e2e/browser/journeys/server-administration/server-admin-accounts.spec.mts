import {
  devices,
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  apiLogin,
  setAccountLocked,
  type ApiUser,
} from '../../../support/account.mts';
import { homeserverSession } from '../../../support/app.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  apiSession,
  deactivateAccount,
  isSignedIn,
  registerServerAdmin,
  seedPerson,
  serverAccount,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';
import { urlSegment } from '../../support/space-journey.mts';

const session = homeserverSession();

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const newAccount = (page: Page) => page.getByTestId('server-admin-users-new');
const username = (page: Page) => page.getByTestId('server-admin-new-username');
const displayName = (page: Page) =>
  page.getByTestId('server-admin-new-display-name');
const password = (page: Page) =>
  page.getByTestId('server-admin-new-account-password');
const createAccount = (page: Page) =>
  page.getByTestId('server-admin-new-account-submit');
const badges = (page: Page) => page.getByTestId('server-admin-item-badges');
const lockedSwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Locked' });

test.describe('New accounts', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('creates an account that its person can sign in to', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'create');
    const adminApi = await apiSession(request, admin);
    const user = `lena-${testResourceId('run')}`;
    const name = `Lena ${testResourceId('run')}`;
    const pass = `${user}-pass`;
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');

    await newAccount(page).click();
    await username(page).fill(user);
    await displayName(page).fill(name);
    await password(page).fill(pass);
    await createAccount(page).click();

    await expect(heading(page)).toHaveText(name);
    const created = await apiLogin(request, session.hs!, user, pass);
    await expect(page.getByTestId('server-admin-item-id')).toHaveText(
      created.userId,
    );
    expect(
      await serverAccount(request, adminApi, created.userId),
    ).toMatchObject({ deactivated: false, admin: false });
  });

  test('leaves the account of a person whose username is taken as it is', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'taken');
    const person = await seedPerson(request, 'Mina');
    const { hs, user, pass } = person.account;
    const otherPassword = `${user}-other-pass`;
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');

    await newAccount(page).click();
    await username(page).fill(user);
    await displayName(page).fill('Someone else');
    await password(page).fill(otherPassword);
    await createAccount(page).click();
    await expect(
      page.getByTestId('server-admin-new-username-error'),
    ).toHaveText(
      'This username is taken. A deactivated account keeps its name.',
    );
    await expect(username(page)).toBeFocused();

    expect(await isSignedIn(request, person.api)).toBe(true);
    expect((await apiLogin(request, hs, user, pass)).userId).toBe(
      person.api.userId,
    );
    await expect(apiLogin(request, hs, user, otherPassword)).rejects.toThrow(
      /403/,
    );
    expect(await displayNameOf(request, person.api)).toBe(person.name);
  });

  test('reactivates a locked person, who stays locked until they are unlocked', async ({
    page,
    request,
  }) => {
    // Leaves room for a Synapse that has only just started; see waitUntilReactivationWorks.
    test.setTimeout(300_000);
    const admin = await registerServerAdmin(request, 'reactivate');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Lars');
    const { userId } = person.api;
    const { hs, user, pass } = person.account;
    const newPassword = `${user}-new-pass`;
    await setAccountLocked(request, adminApi, userId, true);
    await deactivateAccount(request, adminApi, userId);
    await waitUntilReactivationWorks(request, adminApi);
    await signInWithServerAdminOn(page, admin);
    await page.goto(`/admin/users/${urlSegment(userId)}`);
    await expect(badges(page)).toContainText('Deactivated');

    await page.getByTestId('server-admin-user-reactivate').click();
    await expect(page.getByRole('dialog')).toContainText(
      'The account is locked and stays locked until you unlock it.',
    );
    await page.getByTestId('server-admin-new-password').fill(newPassword);
    await page.getByTestId('server-admin-reset-submit').click();
    await expect(page.getByText('The account was reactivated.')).toBeVisible();
    await expect(badges(page)).toHaveText('Locked');
    await expect(lockedSwitch(page)).toBeChecked();
    expect(await serverAccount(request, adminApi, userId)).toMatchObject({
      deactivated: false,
      locked: true,
    });

    await lockedSwitch(page).click();
    await page.getByTestId('alert-confirm').click();
    await expect(lockedSwitch(page)).not.toBeChecked();
    expect((await apiLogin(request, hs, user, newPassword)).userId).toBe(
      userId,
    );
    await expect(apiLogin(request, hs, user, pass)).rejects.toThrow(/403/);
  });
});

test.describe('New accounts on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('creates one from a sheet, also above an open keyboard', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone-create');
    const user = `paula-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/users');

    await newAccount(page).click();
    await expect(username(page)).toBeFocused();
    await expectSheetAtBottomEdge(page);

    await page.setViewportSize({ width: 390, height: 480 });
    await expectSheetAtBottomEdge(page);
    await username(page).fill(user);
    await password(page).fill(pass);
    await expect(createAccount(page)).toBeInViewport({ ratio: 1 });
    await createAccount(page).click();

    await expect(heading(page)).toContainText(user);
    await apiLogin(request, session.hs!, user, pass);
  });
});

/** The sheet slides up as it opens, so this waits until it has settled. */
async function expectSheetAtBottomEdge(page: Page): Promise<void> {
  const sheet = page.getByRole('dialog').getByTestId('dialog-surface');
  await expect(sheet).toHaveAttribute('data-trn-layout', 'sheet');
  await expect
    .poll(async () => {
      const box = await sheet.boundingBox();
      return box && page.viewportSize()!.height - (box.y + box.height);
    })
    .toBeCloseTo(0, 0);
}

/**
 * A new Synapse refuses to reactivate anyone while it still works on its database, which
 * takes it about a minute.
 */
async function waitUntilReactivationWorks(
  request: APIRequestContext,
  admin: ApiUser,
): Promise<void> {
  if (session.kind !== 'synapse') return;
  await expect
    .poll(
      async () => {
        const status = await sendWithRetry('read the database updates', () =>
          request.get(
            `${session.hs}/_synapse/admin/v1/background_updates/status`,
            { headers: admin.headers },
          ),
        );
        return ((await status.json()) as { current_updates: object })
          .current_updates;
      },
      { timeout: 180_000 },
    )
    .toEqual({});
}

async function displayNameOf(
  request: APIRequestContext,
  { headers, userId }: ApiUser,
): Promise<string> {
  const profile = await sendWithRetry('read a display name', () =>
    request.get(
      `${session.hs}/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`,
      { headers },
    ),
  );
  return ((await profile.json()) as { displayname: string }).displayname;
}
