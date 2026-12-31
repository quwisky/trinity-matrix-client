import { expect, test } from '../../../fixtures.mts';
import { homeserverSession } from '../../../support/app.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { freshAccount } from '../../support/encryption-journey.mts';
import { addAccountViaUi } from '../../support/multi-account-journey.mts';
import {
  apiSession,
  openServerAdmin,
  registerServerAdmin,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';

const session = homeserverSession();

test.describe('Server administration beside a sign-in service other than MAS', () => {
  test.skip(
    session.kind !== 'tuwunel-oauth',
    'needs TRINITY_E2E_HOMESERVER=tuwunel-oauth',
  );

  test('lets an admin in at once and offers nobody else a sign-in', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'oauth');
    const { userId: adminId } = await apiSession(request, admin);
    const other = await freshAccount(request, session.hs!, 'oauth-other');
    const { userId: otherId } = await apiSession(request, other);
    // Tuwunel's OAuth server refuses the test app's http redirect. Without the server's OAuth
    // metadata the login page offers the password form instead; how the accounts signed in makes
    // no difference to server administration.
    const metadata = `${session.hs}/_matrix/client/v1/auth_metadata`;
    await page.route(metadata, (route) =>
      route.fulfill({
        status: 404,
        headers: { 'access-control-allow-origin': '*' },
        json: { errcode: 'M_UNRECOGNIZED', error: 'Unrecognized request' },
      }),
    );
    await signInWithServerAdminOn(page, admin);
    await addAccountViaUi(page, other.hs, other.user, other.pass);
    await page.unroute(metadata);

    await openServerAdmin(page, adminId);
    await page.getByTestId('server-admin-tab-users').click();
    await expect(page.getByTestId('server-admin-user').first()).toBeVisible();
    await expect(page.getByTestId('server-admin-end-access')).toHaveCount(0);
    await page.getByTestId('server-admin-close').click();

    await openSettingsSection(page, 'server');
    const block = page.locator(
      `[data-testid="server-block"][data-account="${otherId}"]`,
    );
    await expect(block.getByTestId('server-admin-state')).toContainText(
      "Admin access needs a separate sign-in that Trinity Chat doesn't support yet",
      { timeout: 20_000 },
    );
    await expect(block.getByTestId('server-admin-sign-in-open')).toHaveCount(0);
  });
});
