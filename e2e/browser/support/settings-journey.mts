import {
  devices,
  expect,
  test,
  type Locator,
  type Page,
} from '../../fixtures.mts';
import { login, homeserverSession } from '../../support/app.mts';
import { openSettingsFromRooms } from '../../support/journeys/navigation.mts';

// Authenticated journeys through Settings — theme switching, profile editing,
// device management, and the responsive section submenu (two-pane on desktop,
// list → sub-page on mobile). They need a live homeserver, so the suite skips
// itself when the disposable Synapse wasn't available (no Docker).
export const session = homeserverSession();
export const PIXEL_5 = devices['Pixel 5'];

export const SECTIONS = [
  'profile',
  'appearance',
  'devices',
  'account',
  'security',
  'notifications',
  'server',
  'privacy',
  'gifs',
  'stickers',
  'shortcuts',
  'about',
  'experimental',
  'advanced',
];

// A 1x1 transparent PNG — a valid image the homeserver accepts as an avatar.
export const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export const hasDarkMode = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.classList.contains('dark'));

/** The active Theme, reflected as <html data-theme>; null for the default. */
export const themeAttr = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.documentElement.getAttribute('data-theme'));

/** Open a section inside whichever Settings surface the host owns. */
export async function openSection(page: Page, path: string): Promise<void> {
  await page.getByTestId(`settings-nav-${path}`).click();
  await expect(page.getByTestId('settings-detail')).not.toBeEmpty();
}

/** The dot on the Profile card, which shows the availability other people see. */
export const publishedAvailability = (page: Page): Locator =>
  page.getByTestId('profile-card').locator('.presence-dot');

/** Choose an availability on Profile. It may still be on its way when the sheet is gone. */
export async function chooseAvailability(
  page: Page,
  state: 'online' | 'unavailable' | 'offline',
): Promise<void> {
  await page.getByTestId('profile-availability').click();
  const choice = page.getByTestId(`presence-${state}`);
  await choice.click();
  await expect(choice).toHaveCount(0);
}

/** Save a status message on Profile and wait until the card shows it. */
export async function saveStatus(page: Page, status: string): Promise<void> {
  await page.getByTestId('profile-status-message').click();
  const field = page.getByTestId('presence-status');
  await field.fill(status);
  await page.getByTestId('presence-save').click();
  // The sheet stays open while the write waits out a server's presence rate limit.
  await expect(field).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('profile-status')).toHaveText(status);
}

/** Register the shared authenticated settings setup in each focused spec. */
export function configureSettingsSuite(): void {
  test.skip(
    !session.available,
    'requires the disposable Synapse homeserver (Docker)',
  );

  test.beforeEach(async ({ page }) => {
    await login(page, session);
    await openSettingsFromRooms(page);
    // The host-owned shell loads; on the desktop viewport it auto-lands on Profile.
    await expect(page.getByTestId('settings-nav-profile')).toBeVisible({
      timeout: 20_000,
    });
    // Settings opens as a surface that scales in; hand every spec the settled frame, not a
    // mid-entrance one whose boxes are still scaled.
    await page
      .getByTestId('dialog-surface')
      .first()
      .evaluate((surface) =>
        Promise.all(surface.getAnimations().map((a) => a.finished)),
      );
  });
}
