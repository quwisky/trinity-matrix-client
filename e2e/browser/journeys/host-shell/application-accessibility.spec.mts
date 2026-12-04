import { expect, test } from '../../../fixtures.mts';
import { homeserverSession } from '../../../support/app.mts';
import { openSettingsFromRooms } from '../../../support/journeys/navigation.mts';
import {
  formatAxeResults,
  runAxe,
} from '../../../components/storybook/catalog-accessibility.mts';
import {
  seedFormattedRoom,
  sendMessage,
  signInAndOpen,
} from '../../support/formatted-message-journey.mts';

// Axe over the assembled application. The Storybook catalog scans each component alone;
// only the real screens show what their composition does to names, roles and contrast.
const session = homeserverSession();

// The account button's accessible name is "<display name>, <presence>" while it shows the
// display name and the user ID, so Axe reports label-content-name-mismatch (WCAG 2.5.3).
// A product finding; excluded here so the rest of both signed-in screens stays scanned.
const KNOWN_VIOLATIONS = ['[data-testid="user-menu-trigger"]'];

test.describe('Application screens pass an Axe scan', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('the sign-in page', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByLabel('Homeserver')).toBeVisible({
      timeout: 30_000,
    });

    const scan = await runAxe(page);
    expect(formatAxeResults(scan.violations)).toEqual([]);
  });

  test('a room with a timeline, then Settings over it', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const room = await seedFormattedRoom(request, hs, 'axe');
    await sendMessage(request, hs, room, { body: 'A message to scan' });
    await signInAndOpen(page, room);
    await expect(
      page.locator('.msg__text', { hasText: 'A message to scan' }),
    ).toBeVisible({
      timeout: 30_000,
    });

    const roomScan = await runAxe(page, KNOWN_VIOLATIONS);
    expect(formatAxeResults(roomScan.violations)).toEqual([]);

    await openSettingsFromRooms(page);
    await expect(
      page.getByTestId('settings-detail').getByText(room.account.userId),
    ).toBeVisible({ timeout: 20_000 });
    // A scan during the surface's entrance reads half-faded text as low contrast.
    await page
      .getByTestId('dialog-surface')
      .first()
      .evaluate((surface) =>
        Promise.all(surface.getAnimations().map((a) => a.finished)),
      );
    const settingsScan = await runAxe(page, KNOWN_VIOLATIONS);
    expect(formatAxeResults(settingsScan.violations)).toEqual([]);
  });
});
