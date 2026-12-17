import { test, expect, type Page } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { describeFailure } from '../../../support/http-failure.mts';
import { expectForecastStored } from '../../support/encryption-journey.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

const session = homeserverSession();

/** One animation frame: the first room row's top, and the room-list encryption card. */
interface CardFrame {
  readonly t: number;
  readonly row: number | null;
  /** `forecast`: laid out hidden, before the live status confirms it. */
  readonly card: 'forecast' | 'shown' | null;
  /** The card's box, hidden or shown; null while it is not in the page. */
  readonly box: { readonly width: number; readonly height: number } | null;
  /** The root font size in px, to show larger text applied from the first frame. */
  readonly rootFont: number;
  /** A phone's page slide is running. */
  readonly slide: boolean;
}

declare global {
  interface Window {
    __cardFrames?: CardFrame[];
  }
}

/** Installed before the app loads: record every frame until the test reads the list. */
function recordCardFrames(): void {
  const frames: CardFrame[] = [];
  window.__cardFrames = frames;
  const frame = (): void => {
    const row = document.querySelector('button.channel');
    const card = document.querySelector('[data-testid="encryption-card"]');
    const box = card?.getBoundingClientRect();
    frames.push({
      t: Math.round(performance.now()),
      row: row ? row.getBoundingClientRect().top : null,
      card: card
        ? card.hasAttribute('data-forecast')
          ? 'forecast'
          : 'shown'
        : null,
      box: box ? { width: box.width, height: box.height } : null,
      rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
      slide: document.querySelector('[data-pane-slide]') !== null,
    });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/**
 * Installed before the app loads: text at 200%, as a browser whose default font size is
 * doubled gives. A constructed stylesheet applies before the first frame, and its
 * `!important` survives Trinity's appearance adapter, which clears an inline root font
 * size at start-up when its own text size is the default.
 */
function doubleTextSize(): void {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(':root { font-size: 200% !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** The card's box in the last frame it was a forecast and the first frame it showed. */
function revealBoxes(frames: readonly CardFrame[]): {
  readonly forecast: CardFrame['box'];
  readonly shown: CardFrame['box'];
} | null {
  const shownAt = frames.findIndex(
    (frame, index) =>
      index > 0 &&
      frame.card === 'shown' &&
      frames[index - 1]!.card === 'forecast',
  );
  return shownAt < 0
    ? null
    : { forecast: frames[shownAt - 1]!.box, shown: frames[shownAt]!.box };
}

/** Each frame whose card state differs from the frame before, from the first one. */
const cardChanges = (frames: readonly CardFrame[]) =>
  frames.filter(
    (frame, index) => index === 0 || frame.card !== frames[index - 1]!.card,
  );

/** How long a restart's status read is slowed: well under the forecast's 10 s backstop. */
const STATUS_DELAY_MS = 1_000;

/**
 * Hold the live encryption status of the next load: its request waits for `until()`.
 * A restored session reads its status from local crypto state, except for the Account's
 * default secret-storage key, which it fetches from the homeserver: holding that request
 * is what keeps the status unknown while Rooms draws.
 */
async function holdTrustStatus(
  page: Page,
  until: () => Promise<void>,
): Promise<void> {
  await page.route(
    '**/_matrix/client/*/user/*/account_data/m.secret_storage.default_key',
    async (route) => {
      await until();
      await route.fallback();
    },
  );
}

/** Frames from the first one that drew a room row, a couple of frames past `settled`. */
async function framesWithRow(page: Page): Promise<CardFrame[]> {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const frames = await page.evaluate(() => window.__cardFrames ?? []);
  return frames.slice(frames.findIndex((frame) => frame.row !== null));
}

/*
 * The encryption prompt is a card above the room list's rows. It must never move
 * the list under a tap in flight: on a restart the stored forecast holds its space, hidden,
 * from the first frame, and a card that arrives once the list is on a phone's screen waits
 * for the next page switch.
 */
test.describe('Encryption card in the room list', () => {
  test.skip(
    !session.available,
    'requires the disposable homeserver (Docker or native Synapse)',
  );

  let account: HomeserverSession;

  test.beforeAll(async ({ request, workerResourceNamespace }) => {
    const runId = workerResourceNamespace.role('startup-banner');
    const user = `banner-user-${runId}`;
    const pass = `${user}-pass`;
    const hs = session.hs as string;
    account = { available: true, hs, user, pass };
    await registerUser(request, user, pass);
    const { accessToken, userId } = await passwordLogin(
      request,
      hs,
      user,
      pass,
    );
    const headers = { Authorization: `Bearer ${accessToken}` };
    const created = await request.post(`${hs}/_matrix/client/v3/createRoom`, {
      headers,
      data: { name: `Banner room ${runId}` },
    });
    if (!created.ok()) {
      throw new Error(await describeFailure('createRoom', created));
    }
    const { room_id: roomId } = (await created.json()) as { room_id: string };
    // A direct message, so the room is in the default Home list without switching views.
    const direct = await request.put(
      `${hs}/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/m.direct`,
      { headers, data: { '@ghost:localhost': [roomId] } },
    );
    if (!direct.ok()) {
      throw new Error(await describeFailure('m.direct', direct));
    }
  });

  /*
   * A fresh device has no forecast, so the card arrives after the first row: nothing may
   * show or move while the list is read. Opening a room is the next page switch, and the
   * card is released once that slide has ended, never during it. Back on the list it shows,
   * and dismissing it holds for the session while setup stays in Settings › Security.
   */
  test('a card arriving after the first row waits for the next page switch, and dismissing it keeps setup in Security at 390px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(recordCardFrames);
    await login(page, account);
    const room = page.locator('button.channel').first();
    await expect(room).toBeVisible();
    // Let the encryption status arrive: nothing may show or move.
    await expectForecastStored(page, 'needs-setup');
    await page.waitForTimeout(500);

    const frames = await framesWithRow(page);
    const first = frames[0]!;
    expect(
      frames.filter((frame) => frame.card !== null),
      'no card while the list is being read',
    ).toEqual([]);
    expect(
      frames.filter((frame) => Math.abs(frame.row! - first.row!) > 0.5),
      `row first drawn at y=${first.row}`,
    ).toEqual([]);

    await page.evaluate(() => {
      window.__cardFrames!.length = 0;
    });
    await room.click();
    await expect(page.getByTestId('composer-input')).toBeVisible();
    await page.waitForTimeout(300);
    const switchFrames = await page.evaluate(() => window.__cardFrames ?? []);
    const sliding = switchFrames.filter((frame) => frame.slide);
    expect(
      sliding.length,
      'the slide must be on screen to measure it',
    ).toBeGreaterThan(0);
    expect(
      sliding.filter((frame) => frame.card !== null),
      'no card while the slide is running',
    ).toEqual([]);

    await page.getByTestId('back-to-rooms').click();
    const card = page.getByTestId('encryption-card');
    await expect(card).toContainText('Encryption isn’t set up');
    await expect(
      card.getByRole('button', { name: 'Set up', exact: true }),
    ).toBeVisible();
    await card
      .getByRole('button', { name: 'Dismiss: Encryption isn’t set up' })
      .click();
    await expect(card).toHaveCount(0);

    await openSettingsSection(page, 'security');
    await expect(page.getByTestId('security-setup')).toBeVisible({
      timeout: 20_000,
    });
  });

  /*
   * On a restart the device already knows which prompt the Account needed last time, so the
   * card holds its place, laid out but hidden, from the first frame, and the live status only
   * reveals it in place: neither the row nor the card's box may change.
   *
   * Here the restored session reads its status before Rooms draws, so the read of the
   * secret-storage key is slowed by a second, as on a phone's network; without that the
   * card is confirmed before the first row and nothing would be measured. The test checks
   * the forecast really held the place while the row was on screen.
   */
  for (const width of [320, 390]) {
    for (const text of ['100%', '200%'] as const) {
      test(`after a restart the card holds its place while it is confirmed at ${width}px, ${text} text`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 844 });
        await login(page, account);
        await expectForecastStored(page, 'needs-setup');

        // Restart: same storage, fresh page. The forecast is now on disk.
        await holdTrustStatus(
          page,
          () => new Promise((resolve) => setTimeout(resolve, STATUS_DELAY_MS)),
        );
        await page.addInitScript(recordCardFrames);
        if (text === '200%') {
          await page.addInitScript(doubleTextSize);
        }
        await page.reload();
        const card = page.getByTestId('encryption-card');
        await expect(
          card.getByRole('button', { name: 'Set up', exact: true }),
        ).toBeVisible();
        await expect(card).not.toHaveAttribute('data-forecast');

        const frames = await framesWithRow(page);
        expect(frames.length).toBeGreaterThan(0);
        const first = frames[0]!;
        expect(
          [...new Set(frames.map(({ rootFont }) => rootFont))],
          'root font size (px) in every frame from the first row',
        ).toEqual([text === '200%' ? 32 : 16]);
        const changes = cardChanges(frames);
        test.info().annotations.push({
          type: 'card changes',
          description: JSON.stringify(changes),
        });
        expect(
          changes.map(({ card }) => card),
          'the forecast held the place when the first row was drawn, then was revealed; ' +
            `card changes: ${JSON.stringify(changes)}`,
        ).toEqual(['forecast', 'shown']);
        const moved = frames.filter(
          (frame) =>
            frame.row === null || Math.abs(frame.row - first.row!) > 0.5,
        );
        expect(
          moved,
          `row first drawn at y=${first.row}; card changes: ${JSON.stringify(changes)}`,
        ).toEqual([]);
        const boxes = revealBoxes(frames);
        test.info().annotations.push({
          type: 'card box',
          description: JSON.stringify(boxes),
        });
        expect(boxes?.forecast, 'card box while hidden').toBeTruthy();
        expect(boxes!.shown, 'card box when revealed').toEqual(boxes!.forecast);

        // The card is the first item of the room list: below its header and filter, above
        // the rows.
        const order = await page.evaluate(() => {
          const card = document.querySelector('trn-encryption-card')!;
          const box = (selector: string) =>
            document.querySelector(selector)!.getBoundingClientRect();
          return {
            inList: card.closest('trn-channel-sidebar') !== null,
            filterBottom: box('.sidebar__filter').bottom,
            cardTop: box('trn-encryption-card').top,
            cardBottom: box('trn-encryption-card').bottom,
            rowTop: box('button.channel').top,
          };
        });
        expect(order.inList).toBe(true);
        expect(order.cardTop).toBeGreaterThanOrEqual(order.filterBottom - 0.5);
        expect(order.cardBottom).toBeLessThanOrEqual(order.rowTop + 0.5);
      });
    }
  }

  /*
   * The hidden card is inert: its action must not take focus before the live status
   * confirms it. Holding the secret-storage key read keeps the card a forecast while the
   * keyboard is tried. Once it is released the same card is revealed, and only then does
   * Tab reach its action.
   *
   * Time budget: while the status is loading, the forecast holds the place until the
   * `FORECAST_HOLD_MS` backstop (10 s, in `@trinity/data-access/trust`). Everything from
   * the Account becoming active after the reload to the Tab checks below must fit in that
   * window, or the stored forecast is dropped and there is no hidden card left to test.
   */
  test('after a restart the hidden card takes no focus until it is confirmed at 390px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page, account);
    await expectForecastStored(page, 'needs-setup');

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await holdTrustStatus(page, () => released);
    await page.reload();
    const card = page.getByTestId('encryption-card');
    try {
      // From here to the Tab checks: within FORECAST_HOLD_MS (10 s) of the Account
      // becoming active, while the forecast still holds the place.
      await expect(page.locator('button.channel').first()).toBeVisible();
      await expect(card).toHaveAttribute('data-forecast');
      await expect(card).toBeHidden();
      // A focusable stand-in for whatever precedes the card, placed right before it and
      // out of flow, so Tab from it goes to the card's action if anything can.
      await page.evaluate(() => {
        const before = document.createElement('span');
        before.tabIndex = 0;
        before.dataset['testid'] = 'before-card';
        before.style.position = 'absolute';
        before.style.inlineSize = '1px';
        before.style.blockSize = '1px';
        document.querySelector('trn-encryption-card')!.before(before);
        before.focus();
      });
      await page.keyboard.press('Tab');
      const hidden = await page.evaluate(() => ({
        forecast:
          document.querySelector(
            '[data-testid="encryption-card"][data-forecast]',
          ) !== null,
        inCard: document.activeElement?.closest('trn-encryption-card') != null,
        focused: document.activeElement?.outerHTML.slice(0, 80) ?? null,
      }));
      test.info().annotations.push({
        type: 'focus after Tab while hidden',
        description: String(hidden.focused),
      });
      expect(hidden.forecast, 'the card was still hidden after Tab').toBe(true);
      expect(
        hidden.inCard,
        `Tab focused ${hidden.focused} inside the hidden card`,
      ).toBe(false);
    } finally {
      release();
    }

    await expect(
      card.getByRole('button', { name: 'Set up', exact: true }),
    ).toBeVisible();
    await expect(card).not.toHaveAttribute('data-forecast');
    await page.getByTestId('before-card').focus();
    await page.keyboard.press('Tab');
    // The dismiss button sits in the card's title row, before its action.
    await expect(
      card.getByRole('button', { name: 'Dismiss: Encryption isn’t set up' }),
      'the confirmed card takes focus',
    ).toBeFocused();
  });
});
