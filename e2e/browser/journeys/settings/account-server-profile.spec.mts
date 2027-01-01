import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Locator,
  type Page,
  type Route,
} from '../../../fixtures.mts';
import { apiLogin, registerUser } from '../../../support/account.mts';
import { login, readPreference } from '../../../support/app.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import {
  PNG_1x1,
  chooseAvailability,
  configureSettingsSuite,
  openSection,
  publishedAvailability,
  saveStatus,
  session,
} from '../../support/settings-journey.mts';
import { createRoom, membership } from '../../support/space-journey.mts';
import { isTuwunel } from '../../../support/homeserver/kind.mts';

/** The software row for the homeserver this run selected (`TRINITY_E2E_HOMESERVER`). */
const SOFTWARE = isTuwunel(session.kind) ? 'Tuwunel' : 'Synapse';

test.describe('Settings', () => {
  configureSettingsSuite();

  test('shows the homeserver software and version for the signed-in account', async ({
    page,
  }) => {
    // The one claim jsdom cannot make: that a real cross-origin request for
    // /_matrix/federation/v1/version survives the app's real CSP
    // (`connect-src 'self' https: wss:`) in a real browser. The probe logic, its two-attempt
    // fallback and the whole failure taxonomy are unit-tested; this is the wire.
    await openSection(page, 'server');

    const block = page.getByTestId('server-block').first();
    await expect(block).toBeVisible({ timeout: 20_000 });

    // The shape, not the number: hardcoding the version would make this a second place the
    // homeserver image pin has to be bumped, and it would fail for a reason that is not a bug.
    await expect(block.getByTestId('hs-software')).toHaveText(
      new RegExp(`^\\s*${SOFTWARE} \\d+\\.\\d+`),
      { timeout: 20_000 },
    );
    await expect(block.getByTestId('hs-url')).toHaveText(session.hs as string);
    // Spec versions come from a separate request, so a green software row does not imply it.
    await expect(block.getByTestId('hs-spec-versions')).toContainText('v1.');
  });

  test('keeps homeserver versions out of the account switcher', async ({
    page,
  }) => {
    // Homeserver details belong in Settings → Server. The account switcher stays focused on
    // identity and actions, so opening it must not render the old per-row version metadata.
    await page.goto('/rooms');
    await page.getByTestId('user-menu-trigger').click();

    await expect(page.getByTestId('account-row')).toBeVisible();
    await expect(page.getByTestId('account-row-server')).toHaveCount(0);
  });

  test('expanding the unstable features does not add a second scrollbar', async ({
    page,
  }) => {
    // jsdom has no layout, so this can only be checked in a browser. At a line per flag the
    // disclosure added ~256px to the block, which pushed the settings detail pane into its
    // own scrollbar beside the submenu's on any window under ~610px tall. 600px is inside
    // the band that used to fail and is an ordinary laptop-with-dock height.
    await page.setViewportSize({ width: 1280, height: 600 });
    await openSection(page, 'server');
    await expect(page.getByTestId('hs-software')).toBeVisible({
      timeout: 20_000,
    });

    const detailGeometry = () =>
      page.getByTestId('settings-detail').evaluate((pane) => {
        const rect = pane.getBoundingClientRect();
        let ancestorScrollbars = 0;
        for (
          let parent = pane.parentElement;
          parent;
          parent = parent.parentElement
        ) {
          const overflow = getComputedStyle(parent).overflowY;
          if (
            /^(auto|scroll)$/.test(overflow) &&
            parent.scrollHeight > parent.clientHeight + 1
          ) {
            ancestorScrollbars++;
          }
        }
        return {
          overflows: pane.scrollHeight > pane.clientHeight + 1,
          scrolls: /^(auto|scroll)$/.test(getComputedStyle(pane).overflowY),
          ancestorScrollbars,
          documentOverflow: document.scrollingElement
            ? document.scrollingElement.scrollHeight -
              document.scrollingElement.clientHeight
            : 0,
          contained: rect.left >= -1 && rect.right <= innerWidth + 1,
          horizontalOverflow: pane.scrollWidth - pane.clientWidth,
        };
      });

    await page.getByTestId('hs-unstable').locator('summary').click();
    await expect(page.getByTestId('hs-unstable')).toHaveAttribute('open', '');

    const expanded = await detailGeometry();
    expect(expanded.ancestorScrollbars).toBe(0);
    expect(expanded.documentOverflow).toBeLessThanOrEqual(1);
    expect(expanded.contained).toBe(true);
    expect(expanded.horizontalOverflow).toBeLessThanOrEqual(1);
    // The settings layer is the viewport, so the detail pane is its one content scroller.
    // It may need to scroll once the flags are open (Tuwunel advertises ~40, which wrap
    // compactly below); what matters is that no ancestor grows a second scrollbar.
    if (expanded.overflows) {
      expect(expanded.scrolls).toBe(true);
    }
    const flagRows = await page
      .getByTestId('hs-unstable')
      .locator('li')
      .evaluateAll((flags) => ({
        count: flags.length,
        rows: new Set(
          flags.map((flag) => Math.round(flag.getBoundingClientRect().top)),
        ).size,
      }));
    expect(flagRows.count).toBeGreaterThan(1);
    // At least two flags to a line on average. One shared line out of ~40 flags passed a bare
    // "fewer rows than flags" while a 16rem column held the list to a flag per line.
    expect(
      flagRows.rows,
      'flags wrap compactly instead of one flag per line',
    ).toBeLessThanOrEqual(flagRows.count / 2);
  });

  test('re-checks the server on demand', async ({ page }) => {
    // "Check again" is the requirement the whole surface exists for — noticing that the
    // value CHANGED — so the button has to actually re-run the probe rather than re-render
    // what was cached at login.
    await openSection(page, 'server');
    const software = page
      .getByTestId('server-block')
      .first()
      .getByTestId('hs-software');
    await expect(software).toHaveText(new RegExp(`^\\s*${SOFTWARE}`), {
      timeout: 20_000,
    });

    const versions = page.waitForResponse(
      (res) => res.url().includes('/_matrix/federation/v1/version'),
      { timeout: 20_000 },
    );
    await page.getByTestId('server-check-again').click();
    await versions;

    await expect(software).toHaveText(new RegExp(`^\\s*${SOFTWARE}`));
  });

  test('edits and saves the display name', async ({ page }) => {
    await openSection(page, 'profile');
    const name = `E2E ${testResourceId('display-name')}`;
    await page.getByTestId('profile-name').click();
    const field = page.getByTestId('display-name-input');
    await field.fill(name);
    await field.press('Enter');

    // The sheet closes once the homeserver has the name; the card and the row show it.
    await expect(field).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId('profile-display-name')).toHaveText(name);
    await expect(page.getByTestId('profile-name')).toContainText(name);
  });

  test('shows the app version and commit in the settings footer', async ({
    page,
  }) => {
    // "Trinity Chat v<semver> · <short commit>" — the version (a `-next.N` prerelease on
    // develop) + a real git short hash regenerated at build time (a `-dirty` suffix
    // may follow on a modified tree).
    await expect(page.getByTestId('settings-build')).toHaveText(
      /Trinity Chat v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)? · [0-9a-f]{7}/,
    );
  });

  test('sets your presence state and status message', async ({ page }) => {
    await openSection(page, 'profile');

    // "Away" applies as soon as it is chosen.
    await chooseAvailability(page, 'unavailable');
    await expect(publishedAvailability(page)).toHaveAttribute(
      'data-presence',
      'unavailable',
      { timeout: 20_000 },
    );

    // Saving a status message keeps the availability.
    await saveStatus(page, 'at lunch');
    await expect(publishedAvailability(page)).toHaveAttribute(
      'data-presence',
      'unavailable',
    );
    await expect(page.getByTestId('profile-availability')).toContainText(
      'Away',
    );
    await expect(page.getByTestId('profile-status-message')).toContainText(
      'at lunch',
    );
  });

  test('opens the old Presence address on Profile', async ({ page }) => {
    // Short enough that Presence starts below the fold and has to be scrolled to.
    await page.setViewportSize({ width: 390, height: 480 });
    await page.goto('/settings/presence');

    const heading = page.getByRole('heading', { name: 'Presence' });
    await expect(heading).toBeInViewport({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/settings\/profile#presence$/);
    // The rows above it fill in after the page has opened; the heading stays in view.
    await expect(page.locator('#profile-name-value')).toHaveText(/\S/);
    await expect(heading).toBeInViewport();
    expect(
      await page
        .getByTestId('settings-detail')
        .evaluate((pane) => pane.scrollTop),
    ).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Back to sections' }).click();
    await expect(page.getByTestId('settings-nav-profile')).toBeVisible();
    await expect(page.getByTestId('settings-nav-presence')).toHaveCount(0);
    await expect(heading).toBeHidden();
  });

  test('lists the current device under Devices', async ({ page }) => {
    await openSection(page, 'devices');
    const devices = page.locator('trn-devices-section');
    // The page heading is the section name, outside the section component.
    await expect(
      page.locator('.settings-layout__column h1', { hasText: 'Devices' }),
    ).toBeVisible({ timeout: 20_000 });
    // Once the list loads, the signed-in session carries a "This device" badge.
    await expect(devices.getByText('This device')).toBeVisible({
      timeout: 30_000,
    });
  });

  test('turns on loading images after fast scrolling and keeps the choice', async ({
    page,
  }) => {
    await openSection(page, 'experimental');
    const KEY = 'trinity.flags.defer-media-while-scrolling';
    const read = () => readPreference(page, KEY);
    const toggle = page.getByRole('switch', {
      name: 'Load images after fast scrolling',
    });

    // An opt-in: off, with nothing stored, until the person turns it on.
    await expect(toggle).not.toBeChecked();
    expect(await read()).toBeNull();

    await toggle.click();
    await expect.poll(read).toBe('true');

    await page.goto('/settings/experimental');
    await page.reload();
    await expect(toggle).toBeChecked({ timeout: 20_000 });

    await toggle.click();
    await expect.poll(read).toBe('false');
  });

  test('turns on blank rows while scrolling fast and keeps the choice', async ({
    page,
  }) => {
    await openSection(page, 'experimental');
    const KEY = 'trinity.flags.fling-placeholders';
    const read = () => readPreference(page, KEY);
    const toggle = page.getByRole('switch', {
      name: 'Blank rows while scrolling fast',
    });

    // An opt-in: off, with nothing stored, until the person turns it on.
    await expect(toggle).not.toBeChecked();
    expect(await read()).toBeNull();

    await toggle.click();
    await expect.poll(read).toBe('true');

    await page.goto('/settings/experimental');
    await page.reload();
    await expect(toggle).toBeChecked({ timeout: 20_000 });

    await toggle.click();
    await expect.poll(read).toBe('false');
  });
});

// These change what other people see, so each journey signs in to an account of its own.
test.describe('Your own profile', () => {
  test.skip(!session.available, 'needs a homeserver (Docker)');

  test('changes the profile picture from its row', async ({
    page,
    request,
  }) => {
    await openOwnProfile(page, request, 'picture');
    const row = page.getByTestId('profile-picture');
    const picture = page.getByTestId('profile-card').locator('trn-avatar img');
    await expect(row).toContainText('None');
    await expect(picture).toHaveCount(0);

    // With no picture yet, the row opens the file chooser at once.
    await pickPicture(page, row);
    await expect(row).toContainText('Added', { timeout: 30_000 });
    await expect(picture).toBeVisible({ timeout: 30_000 });
    const firstPicture = (await picture.getAttribute('src')) as string;

    await row.click();
    await pickPicture(page, page.getByTestId('picture-choose'));
    await expect(picture).not.toHaveAttribute('src', firstPicture, {
      timeout: 30_000,
    });
    await expect(picture).toBeVisible();
  });

  test('removes the profile picture, and another person sees it gone', async ({
    page,
    request,
  }) => {
    const { pictureFriendSees } = await openOwnProfile(
      page,
      request,
      'removal',
    );
    const row = page.getByTestId('profile-picture');
    await pickPicture(page, row);
    await expect
      .poll(pictureFriendSees, { timeout: 30_000 })
      .toMatch(/^mxc:\/\//);
    await expect(row).toContainText('Added');

    await row.click();
    await page.getByTestId('picture-remove').click();
    await expect(row).toContainText('None', { timeout: 20_000 });
    await expect(
      page.getByTestId('profile-card').locator('trn-avatar img'),
    ).toHaveCount(0);
    await expect.poll(pictureFriendSees, { timeout: 20_000 }).toBe('');
  });

  test('keeps an availability and a status saved right after it', async ({
    page,
    request,
  }) => {
    const { presenceFriendSees } = await openOwnProfile(
      page,
      request,
      'both-saved',
    );
    const presenceAnswers = await refuseSecondPresenceWrite(page);

    await chooseAvailability(page, 'unavailable');
    await saveStatus(page, 'Back at 3');
    expect(presenceAnswers).toEqual(['accepted', 'refused', 'accepted']);

    await expect(publishedAvailability(page)).toHaveAttribute(
      'data-presence',
      'unavailable',
    );
    await expect
      .poll(presenceFriendSees, { timeout: 60_000 })
      .toEqual({ presence: 'unavailable', status: 'Back at 3' });
  });

  test.describe('on a 320 px phone', () => {
    test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

    test('wraps long values at the largest text size', async ({
      page,
      request,
    }, testInfo) => {
      const attachScreenshot = async (name: string) =>
        testInfo.attach(name, {
          body: await page.screenshot({ animations: 'disabled' }),
          contentType: 'image/png',
        });
      const name = 'longname'.repeat(13).slice(0, 100);
      const status = 'longstatus'.repeat(6);
      await openOwnProfile(page, request, 'wrap');
      // The most that the device's text size and the app's own reach together.
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '250%';
      });
      await expect(page.locator('html')).toHaveCSS('font-size', '40px');

      await page.getByTestId('profile-name').click();
      const nameField = page.getByTestId('display-name-input');
      await nameField.fill(name);
      await attachScreenshot('name-sheet');
      expect(await textRoomInEm(nameField)).toBeGreaterThan(2);
      await saveInFittingSheet(page, 'save-name');

      await page.getByTestId('profile-time-zone').click();
      await page.getByTestId('time-zone-device').click();
      await attachScreenshot('time-zone-sheet');
      await saveInFittingSheet(page, 'time-zone-save');

      await page.getByTestId('profile-status-message').click();
      const statusField = page.getByTestId('presence-status');
      await statusField.fill(status);
      await attachScreenshot('status-sheet');
      // The typed text stays visible beside the counter and the clear button.
      expect(await textRoomInEm(statusField)).toBeGreaterThan(2);
      await saveInFittingSheet(page, 'presence-save');

      const pane = page.getByTestId('settings-detail');
      expect(await sidewaysScroll(pane)).toBeLessThanOrEqual(1);
      for (const [value, text] of [
        [page.getByTestId('profile-display-name'), name],
        [page.getByTestId('profile-status'), status],
        [page.locator('#profile-name-value'), name],
        [page.locator('#profile-status-message-value'), status],
        [page.locator('#profile-user-id-value'), /^@.+:/],
      ] as const) {
        await expect(value).toHaveText(text);
        await value.scrollIntoViewIfNeeded();
        expect(await textOverrun(value, pane), String(text)).toBeLessThan(1);
      }
      await attachScreenshot('page');
    });
  });
});

interface OwnProfile {
  /** The picture in the friend's member list, or empty when there is none. */
  readonly pictureFriendSees: () => Promise<string>;
  readonly presenceFriendSees: () => Promise<{
    presence: unknown;
    status: unknown;
  }>;
}

/** Signs in to a new account that shares a room with a friend, and opens its Profile. */
async function openOwnProfile(
  page: Page,
  request: APIRequestContext,
  purpose: string,
): Promise<OwnProfile> {
  const hs = session.hs as string;
  const user = testResourceId(purpose);
  const friendUser = testResourceId(`friend-${purpose}`);
  const pass = `${user}-pass`;
  await registerUser(request, user, pass);
  await registerUser(request, friendUser, pass);
  const owner = await apiLogin(request, hs, user, pass);
  const friend = await apiLogin(request, hs, friendUser, pass);
  const roomId = await createRoom(request, hs, owner, `Room ${user}`, {
    invite: [friend.userId],
  });
  await membership(request, hs, friend, roomId, 'join');

  await login(page, { available: true, hs, user, pass });
  await openSettingsSection(page, 'profile');

  const readAsFriend = async (path: string) => {
    const response = await request.get(`${hs}/_matrix/client/v3/${path}`, {
      headers: friend.headers,
    });
    expect(response.ok(), path).toBe(true);
    return (await response.json()) as Record<string, unknown>;
  };
  const ownerId = encodeURIComponent(owner.userId);
  return {
    pictureFriendSees: async () => {
      const member = await readAsFriend(
        `rooms/${encodeURIComponent(roomId)}/state/m.room.member/${ownerId}`,
      );
      return (member['avatar_url'] as string | undefined) ?? '';
    },
    presenceFriendSees: async () => {
      const { presence, status_msg } = await readAsFriend(
        `presence/${ownerId}/status`,
      );
      return { presence, status: status_msg };
    },
  };
}

/** Clicks `opener`, which opens the file chooser, and picks a picture. */
async function pickPicture(page: Page, opener: Locator): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await opener.click();
  await (
    await chooser
  ).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG_1x1 });
}

/**
 * Answers the second presence write as a server does that takes one per few seconds. The
 * test homeservers have that limit lifted. Returns how each write was answered.
 */
async function refuseSecondPresenceWrite(page: Page): Promise<string[]> {
  const answers: string[] = [];
  await page.route(
    '**/_matrix/client/v3/presence/*/status',
    async (route: Route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      if (answers.length !== 1) {
        answers.push('accepted');
        return route.continue();
      }
      answers.push('refused');
      return route.fulfill({
        status: 429,
        headers: { 'access-control-allow-origin': '*' },
        json: {
          errcode: 'M_LIMIT_EXCEEDED',
          error: 'Too Many Requests',
          retry_after_ms: 2_000,
        },
      });
    },
  );
  return answers;
}

/** Reaches Save in an open sheet that does not scroll sideways, and saves. */
async function saveInFittingSheet(
  page: Page,
  saveTestId: string,
): Promise<void> {
  const save = page.getByTestId(saveTestId);
  const sheet = page.getByTestId('dialog-surface').filter({ has: save }).last();
  expect(await sidewaysScroll(sheet)).toBeLessThanOrEqual(1);
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.click();
  await expect(save).toHaveCount(0, { timeout: 20_000 });
}

/** The width a field leaves for its text, in the text's own size. */
const textRoomInEm = (field: Locator): Promise<number> =>
  field.evaluate((element) => {
    const style = getComputedStyle(element);
    const taken = [
      style.paddingLeft,
      style.paddingRight,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].reduce((sum, width) => sum + Number.parseFloat(width), 0);
    return (
      ((element as HTMLElement).offsetWidth - taken) /
      Number.parseFloat(style.fontSize)
    );
  });

/** The furthest that `surface`, or anything in it, scrolls sideways. */
const sidewaysScroll = (surface: Locator): Promise<number> =>
  surface.evaluate((root) =>
    Math.max(
      0,
      ...[root, ...root.querySelectorAll('*')]
        .filter((element) =>
          /^(auto|scroll)$/.test(getComputedStyle(element).overflowX),
        )
        .map((element) => element.scrollWidth - element.clientWidth),
    ),
  );

/** How far text runs past the sides of `pane`; text that wraps does not. */
async function textOverrun(value: Locator, pane: Locator): Promise<number> {
  const paneBox = (await pane.boundingBox())!;
  const text = await value.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right } = range.getBoundingClientRect();
    return { left, right };
  });
  return Math.max(
    paneBox.x - text.left,
    text.right - (paneBox.x + paneBox.width),
  );
}
