import type { TestInfo } from '@playwright/test';
import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { openNamedRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// The Message width setting (Settings, Appearance, Timeline) widens message bodies on a wide
// window and changes nothing where the timeline is already narrower than the standard width.
// jsdom does no layout, so only a browser can show the width follows the setting.
const session = homeserverSession();

const WIDTHS = ['standard', 'wide', 'wider', 'full'] as const;
type Width = (typeof WIDTHS)[number];

const PROSE =
  'A long line of ordinary prose that has to wrap somewhere. '.repeat(12);

async function seedRoom(
  request: Parameters<typeof registerUser>[0],
  hs: string,
): Promise<{ me: HomeserverSession; roomName: string; body: string }> {
  const runId = testResourceId('width');
  const user = `mw-${runId}`;
  const roomName = `Width ${runId}`;
  const body = `${PROSE}${runId}`;
  await registerUser(request, user, `${user}-pass`);
  const author = await apiLogin(request, hs, user, `${user}-pass`);
  const roomId = await createRoom(request, hs, author, roomName);
  const sent = await request.put(
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${runId}`,
    { headers: author.headers, data: { msgtype: 'm.text', body } },
  );
  expect(sent.ok()).toBe(true);
  return {
    me: {
      available: true,
      hs,
      user,
      pass: `${user}-pass`,
    } as HomeserverSession,
    roomName,
    body: runId,
  };
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(name, {
    body: await page.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
}

/** Choose a width in Settings, then return to the room and measure the message body. */
async function bodyWidthAt(
  page: Page,
  roomName: string,
  marker: string,
  width: Width,
): Promise<number> {
  // A phone opens Settings from the room list, not from inside a room.
  await page.goto('/rooms');
  await openSettingsSection(page, 'appearance');
  const setting = page.getByTestId('timeline-message-width');
  await setting.scrollIntoViewIfNeeded();
  await expect(setting).toContainText('Message width');
  const select = page
    .getByTestId('timeline-message-width-select')
    .locator('button')
    .first();
  await select.click();
  await page.getByTestId(`timeline-message-width-${width}`).click();
  await expect(page.getByTestId(`timeline-message-width-${width}`)).toHaveCount(
    0,
  );

  await page.goto('/rooms');
  await openNamedRoom(page, roomName);
  const text = page
    .locator('trn-message-row')
    .filter({ hasText: marker })
    .locator('.msg__text');
  await expect(text).toBeVisible({ timeout: 30_000 });
  const box = await text.boundingBox();
  if (!box) throw new Error('message body has no box');
  return box.width;
}

test.describe('Message width setting (wide window)', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('each wider option gives the message body more of the row', async ({
    page,
    request,
  }, testInfo) => {
    const { me, roomName, body } = await seedRoom(
      request,
      session.hs as string,
    );
    await page.emulateMedia({ colorScheme: 'dark' });
    await login(page, me);

    const measured: number[] = [];
    for (const width of WIDTHS) {
      measured.push(await bodyWidthAt(page, roomName, body, width));
      await shot(page, testInfo, `message-width-${width}`);
    }

    const [standard, wide, wider, full] = measured;
    expect(wide).toBeGreaterThan(standard);
    expect(wider).toBeGreaterThan(wide);
    expect(full).toBeGreaterThanOrEqual(wider);

    // Back to the default: the wider measure is taken off, not left behind.
    expect(await bodyWidthAt(page, roomName, body, 'standard')).toBe(standard);

    // Review evidence at the pull-request desktop size.
    await page.setViewportSize({ width: 1280, height: 800 });
    await shot(page, testInfo, 'message-width-1280-standard');
    await bodyWidthAt(page, roomName, body, 'full');
    await shot(page, testInfo, 'message-width-1280-full');
    await page.goto('/rooms');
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
    const { me, roomName, body } = await seedRoom(
      request,
      session.hs as string,
    );
    await page.emulateMedia({ colorScheme: 'dark' });
    await login(page, me);

    const standard = await bodyWidthAt(page, roomName, body, 'standard');
    const full = await bodyWidthAt(page, roomName, body, 'full');
    await shot(page, testInfo, 'message-width-phone-full');

    expect(full).toBe(standard);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  });
});
