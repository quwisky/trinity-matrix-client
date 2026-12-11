import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import { createRoom } from '../../support/space-journey.mts';

// Covers the room's "Media and files" panel against a real homeserver: the header menu
// opens it, the homeserver's `contains_url` filter picks the attachments out of the room's
// history, an image opens in the lightbox, a file is listed under its own tab, and "Show in
// chat" scrolls the timeline to the message, or shows it in context in the panel when it is
// further back than the timeline pages, and the filter narrows the list by filename or sender.
// The Links tab reads the room's text messages apart and lists the links they show.
// Needs Synapse (Docker).
const session = homeserverSession();
const IMAGE = 'gallery-photo.png';
const FILE = 'gallery-notes.txt';
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
// Beyond the ~600 messages the room's own jump pages back through.
const FILLERS = 700;
// The e2e Synapse allows 100 messages a second per user (burst 100).
const BATCH = 50;

/** A new user with a room of their own, and what fills it over the Client-Server API. */
async function seedRoom(request: APIRequestContext, suffix: string) {
  const hs = session.hs as string;
  const runId = `${testResourceId('run')}${suffix}`;
  const user = `gallery-${runId}`;
  const pass = `${user}-pass`;
  const roomName = `Gallery ${runId}`;

  await registerUser(request, user, pass);
  const { access_token: token } = (await (
    await request.post(`${hs}/_matrix/client/v3/login`, {
      data: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user },
        password: pass,
      },
    })
  ).json()) as { access_token: string };
  const headers = { Authorization: `Bearer ${token}` };
  const roomId = await createRoom(
    request,
    hs,
    { accessToken: token },
    roomName,
  );
  const send = (txn: string, content: Record<string, unknown>) =>
    sendWithRetry(`send ${txn}`, () =>
      request.put(
        `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${runId}${txn}`,
        { headers, data: content },
      ),
    );
  const upload = async (name: string, type: string, data: Buffer) =>
    (
      (await (
        await request.post(
          `${hs}/_matrix/media/v3/upload?filename=${encodeURIComponent(name)}`,
          { headers: { ...headers, 'Content-Type': type }, data },
        )
      ).json()) as { content_uri: string }
    ).content_uri;
  const sendFile = async (name: string) =>
    send(name, {
      msgtype: 'm.file',
      body: name,
      url: await upload(name, 'text/plain', Buffer.from('notes')),
      info: { mimetype: 'text/plain', size: 5 },
    });
  return { hs, runId, user, pass, roomName, send, upload, sendFile };
}

/** Signs the seeded user in and opens their room. */
async function enterRoom(
  page: Page,
  { hs, user, pass, roomName }: Awaited<ReturnType<typeof seedRoom>>,
) {
  await login(page, { available: true, hs, user, pass } as HomeserverSession);
  await openRoom(page, roomName);
}

async function openPanel(page: Page) {
  await page.getByTestId('room-actions-overflow').click();
  await page.getByTestId('overflow-open-media').click();
  const panel = page.getByTestId('room-media-panel');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  return panel;
}

test.describe('Room media and files panel', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('lists the images and files shared in a room', async ({
    page,
    request,
  }) => {
    const room = await seedRoom(request, 'gal');
    const { send, upload, sendFile } = room;
    await send('a', {
      msgtype: 'm.image',
      body: IMAGE,
      url: await upload(IMAGE, 'image/png', PNG_1X1),
      info: { mimetype: 'image/png', size: PNG_1X1.length, w: 1, h: 1 },
    });
    await sendFile(FILE);
    await send('c', { msgtype: 'm.text', body: 'no attachment here' });

    await enterRoom(page, room);
    const panel = await openPanel(page);
    await expect(page).toHaveURL(/panel=media/);

    // Media tab: the one image, as a tile that opens the lightbox.
    const tiles = panel.getByTestId('room-media-item');
    await expect(tiles).toHaveCount(1, { timeout: 30_000 });
    await panel.getByRole('button', { name: `Open image ${IMAGE}` }).click();
    // Opened from the grid the viewer steps through photos, so it is named for the set.
    const lightbox = page.getByRole('dialog', { name: 'Photos' });
    await expect(lightbox.getByRole('img', { name: IMAGE })).toBeVisible({
      timeout: 20_000,
    });
    await page.keyboard.press('Escape');
    await expect(lightbox).toBeHidden();

    // Files tab: the one file, and never the text message.
    await panel.getByTestId('room-media-tab-files').click();
    await expect(tiles).toHaveCount(1);
    await expect(
      panel.getByRole('button', { name: `Download ${FILE}` }),
    ).toBeVisible();

    // "Show in chat" closes the panel on the message's row in the timeline.
    await panel.getByTestId('room-media-show').click();
    await expect(page).not.toHaveURL(/panel=media/);
    await expect(panel).toBeHidden();
    await expect(
      page.locator('.scroll .msg', {
        has: page.getByRole('button', { name: `Download ${FILE}` }),
      }),
    ).toBeVisible();
  });

  test('shows an attachment too far back to scroll to in context, keeping the timeline on screen', async ({
    page,
    request,
  }) => {
    test.slow(); // seeds 700 messages over the API, then pages the timeline back through 600

    const room = await seedRoom(request, 'far');
    const { runId, send } = room;
    await room.sendFile(FILE);
    for (let batch = 0; batch < FILLERS; batch += BATCH) {
      await Promise.all(
        Array.from({ length: BATCH }, (_, n) =>
          send(`f${batch + n}`, {
            msgtype: 'm.text',
            body: `filler ${batch + n} ${runId}`,
          }),
        ),
      );
    }
    // Sent last and alone, so it is the newest message whatever order a batch landed in.
    const newest = `newest ${runId}`;
    await send('newest', { msgtype: 'm.text', body: newest });

    await enterRoom(page, room);
    const newestRow = page.locator('.scroll .msg', { hasText: newest });
    await expect(newestRow).toBeInViewport({ timeout: 30_000 });
    const panel = await openPanel(page);
    await panel.getByTestId('room-media-tab-files').click();
    const show = panel.getByTestId('room-media-show');
    await expect(show).toHaveCount(1, { timeout: 60_000 });
    await show.click();

    // The jump gives up after its pages; the panel stays and shows the message instead.
    const context = page.getByTestId('message-context');
    await expect(
      context.getByRole('heading', { name: 'Message in context' }),
    ).toBeVisible({ timeout: 120_000 });
    // History paged in above a reader at the newest message; the timeline stays on it.
    await expect(newestRow).toBeInViewport();
    await expect(
      context.getByRole('button', { name: `Download ${FILE}` }),
    ).toBeInViewport({ timeout: 30_000 });
    await expect(page).toHaveURL(/panel=media/);
    await expect(
      context.getByRole('button', { name: 'Open in room' }),
    ).toHaveCount(0);

    await context
      .getByRole('button', { name: 'Back to media and files' })
      .click();
    await expect(context).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(show).toBeFocused();
  });

  test('filters the attachments by filename or sender', async ({
    page,
    request,
  }) => {
    const room = await seedRoom(request, 'flt');
    await room.sendFile('budget-report.txt');
    await room.sendFile(FILE);

    await enterRoom(page, room);
    const panel = await openPanel(page);
    await panel.getByTestId('room-media-tab-files').click();
    const rows = panel.getByTestId('room-media-item');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });

    const filter = panel.getByRole('searchbox', {
      name: 'Filter media and files',
    });
    await filter.fill('BUDGET');
    await expect(rows).toHaveCount(1);
    await expect(
      panel.getByRole('button', { name: 'Download budget-report.txt' }),
    ).toBeVisible();

    // The sender's user id matches both.
    await filter.fill(room.user);
    await expect(rows).toHaveCount(2);

    await filter.fill('no-such-file');
    await expect(panel.getByTestId('room-media-no-match')).toContainText(
      'No files match',
    );

    await filter.fill('');
    await expect(rows).toHaveCount(2);
  });

  test('lists the links shared in a room and filters them', async ({
    page,
    request,
  }) => {
    const room = await seedRoom(request, 'lnk');
    await room.send('a', {
      msgtype: 'm.text',
      body: 'the plan: https://example.org/plan',
    });
    await room.send('b', {
      msgtype: 'm.text',
      body: 'and https://example.net/budget for later',
    });
    await room.send('c', { msgtype: 'm.text', body: 'no link here' });
    await room.sendFile(FILE);

    await enterRoom(page, room);
    const panel = await openPanel(page);
    await panel.getByTestId('room-media-tab-links').click();
    const rows = panel.getByTestId('room-media-item');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    // Newest first, and never the file or the message without a link.
    await expect(rows.getByRole('link')).toHaveText([
      'https://example.net/budget',
      'https://example.org/plan',
    ]);
    await expect(rows.first().getByRole('link')).toHaveAttribute(
      'rel',
      'noopener noreferrer',
    );

    const filter = panel.getByRole('searchbox', {
      name: 'Filter media and files',
    });
    await filter.fill('PLAN');
    await expect(rows.getByRole('link')).toHaveText([
      'https://example.org/plan',
    ]);

    await filter.fill('no-such-link');
    await expect(panel.getByTestId('room-media-no-match')).toContainText(
      'No links match',
    );
  });
});
