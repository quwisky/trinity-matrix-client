import { expect, test, type Page } from '../../../fixtures.mts';
import { homeserverSession } from '../../../support/app.mts';
import { openSettingsFromRooms } from '../../../support/journeys/navigation.mts';
import { formatAxeResults, runAxe } from '../../support/axe.mts';
import {
  seedFormattedRoom,
  sendMessage,
  signInAndOpen,
} from '../../support/formatted-message-journey.mts';

// Axe over the assembled application. The Storybook catalog scans each component alone;
// only the real screens show what their composition does to names, roles and contrast.
const session = homeserverSession();

// Product findings, each waived for its one rule and matched on the element's own tag, so
// every other rule still scans it and nothing around it is waived.
const KNOWN_FINDINGS = [
  // Named "<display name>, <presence>" while it shows the display name and the user ID.
  {
    rule: 'label-content-name-mismatch',
    html: 'data-testid="user-menu-trigger"',
  },
  // Neither sits inside a landmark.
  { rule: 'region', html: 'class="banner__text"' },
  { rule: 'region', html: '<trn-pane-handle' },
];

async function signedInViolations(page: Page): Promise<string[]> {
  // A scan during an entrance animation reads half-faded text as low contrast.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === 'running' &&
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )
        // A cancelled animation rejects; it has stopped fading either way.
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const { violations } = await runAxe(page, [], true);
  return formatAxeResults(
    violations
      .map((result) => ({
        ...result,
        nodes: result.nodes.filter(
          ({ html }) =>
            !KNOWN_FINDINGS.some(
              (known) =>
                known.rule === result.id &&
                html.slice(0, html.indexOf('>') + 1).includes(known.html),
            ),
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

    const scan = await runAxe(page, [], true);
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
    await expect(page.getByTestId('profile-user-id')).toContainText(
      room.account.userId,
      { timeout: 20_000 },
    );
    // Hidden until the profile has loaded; the scan has to see the finished page.
    await expect(page.getByTestId('profile-display-name')).toBeVisible({
      timeout: 20_000,
    });
    expect(await signedInViolations(page)).toEqual([]);
  });
});
