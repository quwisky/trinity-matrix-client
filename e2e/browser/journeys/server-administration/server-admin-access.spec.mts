import { expect, test, type Page } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  seedPreference,
} from '../../../support/app.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { signInWithMas } from '../../support/mas.mts';
import {
  registerServerAdmin,
  turnOnServerAdmin,
} from '../../support/server-admin.mts';

const session = homeserverSession();

const seedServerAdminOn = (page: Page): Promise<void> =>
  seedPreference(page, 'trinity.flags.server-admin', 'true');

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

  test('recognises an admin of the server', async ({ page, request }) => {
    const admin = await registerServerAdmin(request, 'access');
    await seedServerAdminOn(page);
    await login(page, admin);

    await expectAdminState(page, 'admin');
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
