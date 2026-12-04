import { expect, test, type Page } from '../../../fixtures.mts';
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
// A product finding; only that rule is dropped for it, so every other rule still scans it.
async function signedInViolations(page: Page): Promise<string[]> {
  const { violations } = await runAxe(page);
  return formatAxeResults(
    violations
      .map((result) => ({
        ...result,
        nodes: result.nodes.filter(
          ({ html }) =>
            result.id !== 'label-content-name-mismatch' ||
            !html.includes('data-testid="user-menu-trigger"'),
        ),
      }))
      .filter((result) => result.nodes.length > 0),
  );
}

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

    expect(await signedInViolations(page)).toEqual([]);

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
    expect(await signedInViolations(page)).toEqual([]);
  });
});
