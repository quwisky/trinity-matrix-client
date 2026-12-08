import type { TestInfo } from '@playwright/test';
import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import {
  closeSettings,
  openSettingsSection,
} from '../../../support/journeys/navigation.mts';
import { openNamedRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// The Message width setting (Settings, Appearance, Timeline) widens message bodies on a wide
// window and changes nothing where the timeline is already narrower than the standard width.
// jsdom does no layout, so only a browser can show the width follows the setting.
const session = homeserverSession();

const WIDTHS = [
  ['standard', 'Standard'],
  ['wide', 'Wide'],
  ['wider', 'Wider'],
  ['full', 'Full width'],
] as const;
type Width = (typeof WIDTHS)[number][0];

const PROSE =
  'A long line of ordinary prose that has to wrap somewhere. '.repeat(12);

/** A room with one plain and one formatted message, which take different width rules. */
async function seedRoom(
  request: Parameters<typeof registerUser>[0],
  hs: string,
): Promise<{ me: HomeserverSession; roomName: string; marker: string }> {
  const runId = testResourceId('width');
  const user = `mw-${runId}`;
  const roomName = `Width ${runId}`;
  const body = `${PROSE}${runId}`;
  await registerUser(request, user, `${user}-pass`);
  const author = await apiLogin(request, hs, user, `${user}-pass`);
  const roomId = await createRoom(request, hs, author, roomName);
  for (const [txn, content] of [
    ['plain', { msgtype: 'm.text', body }],
    [
      'html',
      {
        msgtype: 'm.text',
        body,
        format: 'org.matrix.custom.html',
        formatted_body: `<p>${body}</p>`,
      },
    ],
  ] as const) {
    const sent = await request.put(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${runId}-${txn}`,
      { headers: author.headers, data: content },
    );
    expect(sent.ok()).toBe(true);
  }
  return {
    me: {
      available: true,
      hs,
      user,
      pass: `${user}-pass`,
    } as HomeserverSession,
    roomName,
    marker: runId,
  };
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
}

/** Pick a width on the open Appearance page and wait for it to be saved. */
async function chooseWidth(page: Page, width: Width): Promise<void> {
  const setting = page.getByTestId('timeline-message-width');
  await setting.scrollIntoViewIfNeeded();
  await expect(setting).toContainText('Message width');
  const select = page
    .getByTestId('timeline-message-width-select')
    .locator('button')
    .first();
  await select.click();
  await page.getByTestId(`timeline-message-width-${width}`).click();
  // The select shows the new choice only once the store has committed it.
  await expect(select).toHaveText(
    WIDTHS.find(([id]) => id === width)?.[1] ?? '',
  );
}

/** The two bodies' widths in the open room, and whether the timeline scrolls sideways. */
async function measure(page: Page, marker: string) {
  const rows = page.locator('trn-message-row').filter({ hasText: marker });
  const plain = rows.locator('.msg__text:not(.msg__text--html)');
  const html = rows.locator('.msg__text--html');
  await expect(plain).toBeVisible({ timeout: 30_000 });
  await expect(html).toBeVisible();
  const width = async (body: typeof plain): Promise<number> => {
    const box = await body.boundingBox();
    if (!box) throw new Error('message body has no box');
    return box.width;
  };
  return {
    plain: await width(plain),
    html: await width(html),
    scrollsSideways: await rows.first().evaluate((row) => {
      const scroller = row.closest('.scroll');
      return !scroller || scroller.scrollWidth > scroller.clientWidth;
    }),
  };
}

/** Choose a width in Settings, then return to the room and measure it. */
async function measureAt(
  page: Page,
  roomName: string,
  marker: string,
  width: Width,
) {
  // A phone opens Settings from the room list, not from inside a room.
  await page.goto('/rooms');
  await openSettingsSection(page, 'appearance');
  await chooseWidth(page, width);
  await page.goto('/rooms');
  await openNamedRoom(page, roomName);
  return measure(page, marker);
}

test.describe('Message width setting (wide window)', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('each wider option gives the message body more of the row', async ({
    page,
    request,
  }, testInfo) => {
    const { me, roomName, marker } = await seedRoom(
      request,
      session.hs as string,
    );
    await page.emulateMedia({ colorScheme: 'dark' });
    await login(page, me);

    const measured = [];
    for (const [width] of WIDTHS) {
      measured.push(await measureAt(page, roomName, marker, width));
      await shot(page, testInfo, `message-width-${width}`);
    }

    const [standard, wide, wider, full] = measured;
    for (const body of ['plain', 'html'] as const) {
      expect(wide[body]).toBeGreaterThan(standard[body]);
      expect(wider[body]).toBeGreaterThan(wide[body]);
      expect(full[body]).toBeGreaterThanOrEqual(wider[body]);
    }
    expect(full.scrollsSideways).toBe(false);

    // Back to the default: the wider measure is taken off, not left behind.
    expect(await measureAt(page, roomName, marker, 'standard')).toEqual(
      standard,
    );

    // With the room still open behind Settings, the rows follow the change without a reload.
    await openSettingsSection(page, 'appearance');
    await chooseWidth(page, 'full');
    await closeSettings(page);
    await expect.poll(() => measure(page, marker)).toEqual(full);

    // Review evidence at the pull-request desktop size.
    await page.setViewportSize({ width: 1280, height: 800 });
    await shot(page, testInfo, 'message-width-1280-full');
    await measureAt(page, roomName, marker, 'standard');
    await shot(page, testInfo, 'message-width-1280-standard');
    await openSettingsSection(page, 'appearance');
    await page.getByTestId('timeline-message-width').scrollIntoViewIfNeeded();
    await shot(page, testInfo, 'message-width-1280-setting');
  });
});

test.describe('Message width setting (phone width)', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('changes nothing where the row is already narrower than the standard width', async ({
    page,
    request,
  }, testInfo) => {
    const { me, roomName, marker } = await seedRoom(
      request,
      session.hs as string,
    );
    await page.emulateMedia({ colorScheme: 'dark' });
    await login(page, me);

    const standard = await measureAt(page, roomName, marker, 'standard');
    const full = await measureAt(page, roomName, marker, 'full');
    await shot(page, testInfo, 'message-width-phone-full');

    expect(full).toEqual(standard);
    expect(full.scrollsSideways).toBe(false);
  });
});
