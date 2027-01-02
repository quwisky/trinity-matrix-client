import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import {
  fillLabeledInput,
  login,
  readPreference,
  seedPreference,
  homeserverSession,
  waitForRooms,
  type HomeserverSession,
} from '../../../support/app.mts';
import {
  registerUser,
  apiLogin,
  type ApiUser,
} from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { createRoom } from '../../support/space-journey.mts';

// GIF picker journeys. The send path round-trips through the REAL disposable
// Synapse (upload → m.image → sync), like every app-journey spec; only the
// external GIF provider (KLIPY) + its CDN are stubbed with page.route, so the
// suite stays offline of any third-party API and needs no real API key. Requires
// the Synapse homeserver, so it self-skips when Docker is absent.
const session = homeserverSession();

// The admin API + shared-secret used to register throwaway users (hardcoded in
// every spec — there is no shared module for them).

// A real, decodable 1×1 transparent GIF, served for both the picker preview and
// the full download so the send round-trips genuine image bytes.
const GIF_1x1 = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);
const PREVIEW_URL = 'https://media.klipy.com/e2e-preview/trinity.gif';
const FULL_URL = 'https://media.klipy.com/e2e-full/trinity.gif';

const GIF_CONFIG_KEY = 'trinity.gif.config';

/** Register a fresh user and give them a plain (non-DM) room to send into. */
async function seedRoom(
  request: APIRequestContext,
  hs: string,
  runId: string,
): Promise<{
  // seedRoom always registers a user, so narrow away HomeserverSession's optionals.
  reader: HomeserverSession & { user: string; pass: string };
  roomName: string;
  roomId: string;
  api: ApiUser;
}> {
  const user = `gif-${runId}`;
  const pass = `gif-pass-${runId}`;
  const roomName = `GIF E2E ${runId}`;
  await registerUser(request, user, pass);
  const api = await apiLogin(request, hs, user, pass);
  const roomId = await createRoom(request, hs, api, roomName);
  return { reader: { available: true, hs, user, pass }, roomName, roomId, api };
}

/** A pill looks small, but a finger has 44px at every text size: nothing cuts off that area. */
async function expectFingerRoom(pill: Locator): Promise<void> {
  for (const textSize of ['72%', '87.5%', '100%', '125%']) {
    const pressableRows = await pill.evaluate((element, fontSize) => {
      const root = document.documentElement;
      const before = root.style.fontSize;
      root.style.fontSize = fontSize;
      const { left, width } = element.getBoundingClientRect();
      let rows = 0;
      for (let y = 0; y < innerHeight; y++) {
        if (element.contains(document.elementFromPoint(left + width / 2, y))) {
          rows++;
        }
      }
      root.style.fontSize = before;
      return rows;
    }, textSize);
    expect(pressableRows, textSize).toBeGreaterThanOrEqual(44);
  }
}

/** Drive the user-panel "Add account" flow through to a signed-in second account.
 * Mirrors multi-account.spec.mts — each spec hardcodes its own copy. */
async function addAccountViaUi(
  page: Page,
  hs: string,
  user: string,
  pass: string,
): Promise<void> {
  await page.getByTestId('user-menu-trigger').click();
  await page.getByTestId('add-account').click();
  await expect(page.getByTestId('cancel-add')).toBeVisible();
  await fillLabeledInput(page, 'Homeserver', hs);
  await page.getByText('Continue', { exact: true }).click();
  await page
    .getByRole('button', { name: 'Sign in' })
    .waitFor({ timeout: 30_000 });
  await fillLabeledInput(page, 'Username', user);
  await fillLabeledInput(page, 'Password', pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await waitForRooms(page);
}

interface TimelineEvent {
  type?: string;
  sender?: string;
  content?: { msgtype?: string };
}

/** The sender of the newest `m.image` in a room, or null if none has landed yet. */
async function latestImageSender(
  request: APIRequestContext,
  hs: string,
  api: ApiUser,
  roomId: string,
): Promise<string | null> {
  const json = await request
    .get(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=20`,
      { headers: api.headers },
    )
    .then((r) => r.json());
  // `dir=b` walks backwards from the live edge, so the first match is the newest.
  const image = ((json.chunk ?? []) as TimelineEvent[]).find(
    (e) => e.type === 'm.room.message' && e.content?.msgtype === 'm.image',
  );
  return image?.sender ?? null;
}

const gifNamed = (id: number, description: string) => ({
  id: `${id}`,
  content_description: description,
  media_formats: {
    gif: { url: FULL_URL, dims: [220, 160] },
    tinygif: { url: PREVIEW_URL, dims: [220, 160] },
  },
});

const TRENDING = Array.from({ length: 24 }, (_, index) =>
  gifNamed(101 + index, `trending ${index + 1}`),
);
const TRENDING_PAGE_2 = [gifNamed(201, 'second page')];
const FOUND = [gifNamed(301, 'found gif')];
const PAGE_2 = 'page-2';

function klipyAnswer({ pathname, searchParams }: URL): object {
  switch (pathname) {
    case '/v2/categories':
      return {
        tags: ['dance', 'happy', 'wow', 'love', 'hello'].map((searchterm) => ({
          searchterm,
          image: PREVIEW_URL,
        })),
      };
    case '/v2/featured':
      return searchParams.get('pos') === PAGE_2
        ? { results: TRENDING_PAGE_2, next: '' }
        : { results: TRENDING, next: PAGE_2 };
    case '/v2/search':
      return { results: FOUND, next: '' };
    case '/v2/posts': {
      const ids = searchParams.get('ids')?.split(',');
      return {
        results: [...TRENDING, ...TRENDING_PAGE_2, ...FOUND].filter(({ id }) =>
          ids?.includes(id),
        ),
      };
    }
    default:
      throw new Error(`No KLIPY answer for ${pathname}`);
  }
}

/**
 * Stub the KLIPY API + its CDN so the picker is hermetic of any provider. Returns the
 * searches asked for, which grow as the picker asks.
 */
async function stubKlipy(page: Page): Promise<readonly string[]> {
  const searches: string[] = [];
  await page.route('https://*.klipy.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'api.klipy.com') {
      // Preview + full-download hits both resolve to real GIF bytes.
      return route.fulfill({ contentType: 'image/gif', body: GIF_1x1 });
    }
    if (url.pathname === '/v2/search') {
      searches.push(url.searchParams.get('q') ?? '');
    }
    return route.fulfill({ json: klipyAnswer(url) });
  });
  return searches;
}

/** Sign in with a configured GIF provider and open the GIF tab in a room of one's own. */
async function openGifTab(
  page: Page,
  request: APIRequestContext,
  runId: string,
) {
  const room = await seedRoom(request, session.hs as string, runId);
  await seedPreference(
    page,
    GIF_CONFIG_KEY,
    JSON.stringify({ provider: 'klipy', apiKey: 'e2e-key' }),
  );
  const searches = await stubKlipy(page);
  await login(page, room.reader);
  await openSeededRoom(page, room.roomName);
  await page.getByTestId('composer-expressions').click();
  await page.getByTestId('expression-tab-gif').click();
  await expect(gifIn(page, 'trending 1')).toBeVisible({ timeout: 15_000 });
  return { ...room, searches };
}

const gifIn = (scope: Page | Locator, name: string): Locator =>
  scope.getByTestId('picker-grid').getByRole('button', { name, exact: true });

/** Reveal the seeded (non-DM) room under the Rooms rail and open its timeline. */
async function openSeededRoom(page: Page, roomName: string): Promise<void> {
  await page.getByTestId('rail-rooms').click();
  const channel = page.locator('.channel', { hasText: roomName });
  await channel.first().waitFor({ state: 'visible', timeout: 30_000 });
  await channel.first().click();
  await expect(page.locator('.scroll')).toBeVisible({ timeout: 15_000 });
}

test.describe('GIF picker', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('configures a GIF provider + API key in Settings and can clear it', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}s`;
    const { reader } = await seedRoom(request, hs, runId);

    await login(page, reader);
    // GIF config lives on the GIFs section sub-page of the settings submenu.
    await openSettingsSection(page, 'gifs');

    const read = (): Promise<string | null> =>
      readPreference(page, GIF_CONFIG_KEY);
    expect(await read()).toBeNull(); // unconfigured → composer hides the GIFs tab

    await page.getByTestId('gif-provider-giphy').click();
    await page.getByTestId('gif-api-key').fill('e2e-secret-key');
    await page.getByTestId('gif-save').click();

    // Persisted to Preferences, and the Clear affordance appears.
    await expect.poll(read).not.toBeNull();
    expect(JSON.parse((await read()) as string)).toMatchObject({
      provider: 'giphy',
      apiKey: 'e2e-secret-key',
    });
    await expect(page.getByTestId('gif-clear')).toBeVisible();

    // Clear drops the API key (disabling the picker) but must REMEMBER the provider:
    // both live in one stored blob, so removing the whole thing would silently reset
    // the choice to the KLIPY default.
    await page.getByTestId('gif-clear').click();
    await expect
      .poll(async () => JSON.parse((await read()) ?? '{}'))
      .toMatchObject({ provider: 'giphy', apiKey: '' });
    await expect(page.getByTestId('gif-clear')).toHaveCount(0); // picker disabled

    // The remembered choice survives a reload: navigate to the deliberate routed
    // deep-link fallback, then reload that GIFs sub-page.
    // restores and the key field is still GIPHY's, not KLIPY's (GifSettingsService
    // .init reads the provider back at startup).
    await page.goto('/settings/gifs');
    await page.reload();
    await page.waitForURL(/\/settings\/gifs$/, { timeout: 20_000 });
    await expect(page.locator('label[for="gif-api-key"]')).toHaveText(
      'GIPHY API key',
      { timeout: 15_000 },
    );
  });

  test('offers no GIFs tab until a provider is configured', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}h`;
    const { reader, roomName } = await seedRoom(request, hs, runId);

    await login(page, reader);
    await openSeededRoom(page, roomName);

    // Composer is present, but the GIF affordance is not (no key configured): the
    // expression panel opens on the emoji picker with no GIFs tab.
    await expect(page.locator('textarea.composer__input')).toBeVisible();
    await page.getByTestId('composer-expressions').click();
    await expect(page.getByTestId('emoji-picker')).toBeVisible();
    await expect(page.getByTestId('expression-tab-gif')).toHaveCount(0);
  });

  test('searches GIFs and sends the chosen one as an image message', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}g`;
    const { reader, roomName } = await seedRoom(request, hs, runId);

    // Enable the picker before the app boots, and stub the provider API + CDN.
    await seedPreference(
      page,
      GIF_CONFIG_KEY,
      JSON.stringify({ provider: 'klipy', apiKey: 'e2e-key' }),
    );
    await stubKlipy(page);

    await login(page, reader);
    await openSeededRoom(page, roomName);

    // Open the GIFs tab of the expression panel → trending loads (stubbed) → a search
    // replaces it with its results.
    await page.getByTestId('composer-expressions').click();
    await page.getByTestId('expression-tab-gif').click();
    const search = page.getByRole('searchbox', { name: 'Search KLIPY' });
    await expect(search).toBeFocused();
    // Shift+Tab from the search returns to the selected tab, the row's only tab stop.
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('expression-tab-gif')).toBeFocused();
    await expect(gifIn(page, 'trending 1')).toBeVisible({ timeout: 15_000 });

    await search.fill('wave');
    const firstResult = gifIn(page, 'found gif');
    await expect(firstResult).toBeVisible({ timeout: 15_000 });

    // Pick it → download (stubbed) → upload to the real HS → m.image echoes back
    // and resolves to a ready media bubble in the timeline.
    await firstResult.click();
    await page.waitForFunction(
      () =>
        !!document.querySelector(
          '[data-testid="media-bubble"][data-media-state="ready"]',
        ),
      undefined,
      { timeout: 60_000, polling: 250 },
    );
  });

  test('browses the trending GIFs page by page and by category', async ({
    page,
    request,
  }) => {
    const { searches } = await openGifTab(
      page,
      request,
      `${testResourceId('run')}b`,
    );

    // Four categories leave room for the GIFs below them.
    await expect(gifIn(page, 'love')).toBeInViewport();
    await expect(gifIn(page, 'hello')).toHaveCount(0);
    await expect(gifIn(page, 'trending 1')).toBeInViewport();

    await gifIn(page, 'trending 1').hover();
    await page.mouse.wheel(0, 20_000);
    await expect(gifIn(page, 'second page')).toBeVisible();

    await page.mouse.wheel(0, -20_000);
    await gifIn(page, 'dance').click();
    await expect(page.getByTestId('picker-search')).toHaveValue('dance');
    await expect(gifIn(page, 'found gif')).toBeVisible();
    expect(searches).toEqual(['dance']);
  });

  test('keeps a starred GIF under Favourites over a reload', async ({
    page,
    request,
  }) => {
    const { api, roomName } = await openGifTab(
      page,
      request,
      `${testResourceId('run')}f`,
    );

    await gifIn(page, 'trending 2').hover();
    await page.getByRole('button', { name: 'Save to favourites' }).click();
    await expect(page.getByTestId('gif-announcement')).toHaveText(
      'Saved to favourites',
    );
    await expect
      .poll(
        async () => {
          const response = await request.get(
            `${session.hs}/_matrix/client/v3/user/${encodeURIComponent(api.userId)}/account_data/dev.trinityproject.trinity.favourite_gifs`,
            { headers: api.headers },
          );
          return response.ok() ? JSON.stringify(await response.json()) : '';
        },
        { timeout: 15_000 },
      )
      .toContain('klipy:102');

    await page.reload();
    await openSeededRoom(page, roomName);
    // It opens on the tab used last.
    await page.getByTestId('composer-expressions').click();
    await page.getByTestId('gif-list-favourites').click();
    await expect(
      page.getByRole('button', { name: 'Remove from favourites' }),
    ).toHaveCount(1);
    await expect(gifIn(page, 'trending 2')).toBeVisible();
    await expect(gifIn(page, 'trending 1')).toHaveCount(0);
  });

  test('asks for no GIFs once the picker is closed during the typing', async ({
    page,
    request,
  }) => {
    const { searches } = await openGifTab(
      page,
      request,
      `${testResourceId('run')}c`,
    );
    const search = page.getByTestId('picker-search');

    // The search waits for the typing to rest, so the test decides how much time passes.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 10_000);
    await search.pressSequentially('wave');
    await page.clock.runFor(100);
    await page.keyboard.press('Escape');
    await page.clock.runFor(2_000);
    await expect(page.getByTestId('emoji-picker')).toBeHidden();
    expect(searches).toEqual([]);

    // Left open, the same typing asks.
    await page.getByTestId('composer-expressions').click();
    await page.clock.runFor(1_000);
    await search.fill('wave');
    await page.clock.runFor(1_000);
    await expect.poll(() => searches).toEqual(['wave']);
  });

  test.describe('on a 390×844 phone', () => {
    // A touch screen: with a mouse the picker focuses its search as it opens.
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    test('opens as a bottom sheet and sends a GIF from it', async ({
      page,
      request,
    }) => {
      const hs = session.hs as string;
      const runId = `${testResourceId('run')}p`;
      const { reader, roomName } = await seedRoom(request, hs, runId);

      await seedPreference(
        page,
        GIF_CONFIG_KEY,
        JSON.stringify({ provider: 'klipy', apiKey: 'e2e-key' }),
      );
      await stubKlipy(page);
      await login(page, reader);
      await openSeededRoom(page, roomName);

      // Chromium cannot raise an on-screen keyboard here, so stand in for the visual viewport
      // the way iOS reports one: the layout viewport keeps its 844px and the visible part
      // shrinks above the keyboard. The sheet reads it when it opens.
      await page.evaluate(() => {
        class KeyboardViewport extends EventTarget {
          height = window.innerHeight;
          width = window.innerWidth;
          offsetTop = 0;
          offsetLeft = 0;
          pageTop = 0;
          pageLeft = 0;
          scale = 1;
        }
        const viewport = new KeyboardViewport();
        Object.defineProperty(window, 'visualViewport', {
          configurable: true,
          value: viewport,
        });
        Object.assign(window, {
          e2eKeyboard: (covered: number) => {
            viewport.height = window.innerHeight - covered;
            viewport.dispatchEvent(new Event('resize'));
          },
        });
      });
      const keyboard = (covered: number) =>
        page.evaluate(
          (height) =>
            (
              window as unknown as { e2eKeyboard: (h: number) => void }
            ).e2eKeyboard(height),
          covered,
        );
      const settle = () =>
        page.waitForFunction(() =>
          document
            .getAnimations()
            .every((animation) => animation.playState !== 'running'),
        );

      const trigger = page.getByTestId('composer-expressions');
      await trigger.click();
      const sheet = page.locator('trn-sheet-frame');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByTestId('sheet-handle')).toBeVisible();
      // It opens on Emoji without focusing the search, so the keyboard stays down until a tap.
      const searchField = sheet.getByTestId('picker-search');
      await expect(searchField).toBeVisible({ timeout: 20_000 });
      await expect(searchField).not.toBeFocused();
      await searchField.click();
      await expect(searchField).toBeFocused();

      // A 334px keyboard: the sheet lifts above it and the search stays visible.
      await keyboard(334);
      await settle();
      const lifted = await sheet.boundingBox();
      expect((lifted?.y ?? 0) + (lifted?.height ?? 0)).toBeLessThanOrEqual(
        844 - 334 + 1,
      );
      expect(lifted?.y).toBeGreaterThanOrEqual(0);
      const search = await searchField.boundingBox();
      expect(search?.y).toBeGreaterThanOrEqual(lifted?.y ?? 0);
      expect((search?.y ?? 0) + (search?.height ?? 0)).toBeLessThanOrEqual(
        844 - 334,
      );
      await keyboard(0);
      await expect(sheet.getByTestId('expression-picker')).toHaveAttribute(
        'data-presentation',
        'sheet',
      );
      // Full width and back at the bottom, once settled.
      await settle();
      const box = await sheet.boundingBox();
      expect(box?.x).toBe(0);
      expect(box?.width).toBe(390);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(844 - 2);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);

      // The sheet stays as tall, whatever the tab and its search show.
      const expectSameHeight = async () =>
        expect((await sheet.boundingBox())?.height).toBeCloseTo(box!.height, 0);
      await searchField.fill('zzzz');
      await expect(sheet.getByTestId('picker-empty')).toBeVisible();
      await expectSameHeight();
      await searchField.fill('');

      // The same tabs, and a new one leaves the keyboard down too.
      await sheet.getByTestId('expression-tab-gif').click();
      await expect(searchField).toHaveAccessibleName('Search KLIPY');
      await expect(searchField).not.toBeFocused();
      const firstResult = gifIn(sheet, 'trending 1');
      await expect(firstResult).toBeVisible({ timeout: 15_000 });
      await expectSameHeight();

      const favourites = sheet.getByTestId('gif-list-favourites');
      expect((await favourites.boundingBox())?.height).toBe(27);
      await expectFingerRoom(favourites);
      await firstResult.click();
      await expect(sheet).toBeHidden({ timeout: 15_000 });
      await page.waitForFunction(
        () =>
          !!document.querySelector(
            '[data-testid="media-bubble"][data-media-state="ready"]',
          ),
        undefined,
        { timeout: 60_000, polling: 250 },
      );

      // It reopens on the tab used last, and closing it hands focus back to the trigger.
      await trigger.click();
      await expect(
        page.locator('trn-sheet-frame').getByTestId('expression-tab-gif'),
      ).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Escape');
      await expect(page.locator('trn-sheet-frame')).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  });

  test.describe('on a desktop with a touch screen', () => {
    test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

    test('has room for a finger in the panel', async ({ page, request }) => {
      const hs = session.hs as string;
      const runId = `${testResourceId('run')}t`;
      const { reader, roomName } = await seedRoom(request, hs, runId);

      await seedPreference(
        page,
        GIF_CONFIG_KEY,
        JSON.stringify({ provider: 'klipy', apiKey: 'e2e-key' }),
      );
      await stubKlipy(page);
      await login(page, reader);
      await openSeededRoom(page, roomName);
      // Without it the test would measure the sizes for a mouse.
      expect(
        await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
      ).toBe(true);

      await page.getByTestId('composer-expressions').click();
      const panel = page.getByTestId('expression-picker');
      await expect(panel).toHaveAttribute('data-presentation', 'popover');
      await panel.getByTestId('expression-tab-gif').click();
      await expect(gifIn(panel, 'trending 1')).toBeVisible();

      await expectFingerRoom(panel.getByTestId('gif-list-favourites'));
    });
  });

  test('sends a GIF as the active account after an account switch', async ({
    page,
    request,
  }) => {
    // The GIF picker was built before concurrent multi-account landed. Two things
    // have to hold once both exist: the GIF config is global (one API key serves
    // every signed-in account, so the button survives a switch), and the send path
    // resolves the *active* account's client — a GIF picked while account B is
    // foregrounded must be uploaded and posted by B, never by A.
    test.setTimeout(120_000); // two full UI logins plus a media round-trip

    const hs = session.hs as string;
    const runId = `${testResourceId('run')}ma`;
    const b = await seedRoom(request, hs, runId);

    await seedPreference(
      page,
      GIF_CONFIG_KEY,
      JSON.stringify({ provider: 'klipy', apiKey: 'e2e-key' }),
    );
    await stubKlipy(page);

    // Sign in as account A (the seeded session user), then add B — B becomes active.
    await login(page, session);
    await expect(page.locator('.userbar__handle')).toContainText(
      `@${session.user}:`,
    );
    await addAccountViaUi(page, hs, b.reader.user, b.reader.pass);
    await expect(page.locator('.userbar__handle')).toContainText(
      `@${b.reader.user}:`,
    );

    // B's own room. A is not a member, so reaching its timeline at all already means
    // we're driving B's client.
    await openSeededRoom(page, b.roomName);

    // The GIFs tab is still there under B: the key is global, not account-scoped.
    await page.getByTestId('composer-expressions').click();
    await expect(page.getByTestId('expression-tab-gif')).toBeVisible();
    await page.getByTestId('expression-tab-gif').click();
    const firstResult = gifIn(page, 'trending 1');
    await expect(firstResult).toBeVisible({ timeout: 15_000 });
    await firstResult.click();

    await page.waitForFunction(
      () =>
        !!document.querySelector(
          '[data-testid="media-bubble"][data-media-state="ready"]',
        ),
      undefined,
      { timeout: 60_000, polling: 250 },
    );

    // Ask the homeserver who actually sent it. If the send path had captured account
    // A's client, this would be A's mxid (or the event would never exist, since A
    // cannot post to B's room).
    await expect
      .poll(() => latestImageSender(request, hs, b.api, b.roomId), {
        timeout: 30_000,
        intervals: [500],
      })
      .toBe(b.api.userId);
  });
});
