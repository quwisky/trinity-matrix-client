import { crc32, deflateSync } from 'node:zlib';
import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
} from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import {
  registerUser,
  apiLogin,
  type ApiUser,
} from '../../../support/account.mts';
import { createRoom } from '../../support/space-journey.mts';

// A photo sent from the composer carries a BlurHash of itself in the event's `info`
// (MSC2448, `xyz.amorgan.blurhash`), and an image or video poster that is still loading
// shows the hash it carries as a blurred preview, which goes once the media has loaded.
// Requires the Synapse homeserver.
const session = homeserverSession();

const BLURHASH_KEY = 'xyz.amorgan.blurhash';

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** An 800x400 red-to-blue gradient: wider than the 640 px thumbnail bound, so one is rendered. */
function gradientPng(): Buffer {
  const width = 800;
  const height = 400;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, no interlace
  const row = Buffer.alloc(1 + width * 3); // filter byte 0, then RGB
  for (let x = 0; x < width; x++) {
    const blue = Math.round((x / (width - 1)) * 255);
    row.set([255 - blue, 40, blue], 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The `info` of the newest image message in a room, or null if none has landed yet. */
async function latestImageInfo(
  request: APIRequestContext,
  hs: string,
  api: ApiUser,
  roomId: string,
): Promise<Record<string, unknown> | null> {
  const json = await request
    .get(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=20`,
      { headers: api.headers },
    )
    .then((r) => r.json());
  const image = (
    (json.chunk ?? []) as {
      type?: string;
      content?: { msgtype?: string; info?: Record<string, unknown> };
    }[]
  ).find(
    (e) => e.type === 'm.room.message' && e.content?.msgtype === 'm.image',
  );
  return image?.content?.info ?? null;
}

/**
 * Whether a preview canvas has pixels and is what shows in its box: opaque at its centre,
 * and the topmost element a quarter of the way in (the centre of a video has its play button).
 */
function paintedAndOnTop(canvas: HTMLCanvasElement): boolean {
  const centre = canvas
    .getContext('2d')
    ?.getImageData(canvas.width / 2, canvas.height / 2, 1, 1);
  const box = canvas.getBoundingClientRect();
  const top = document.elementFromPoint(
    box.left + box.width / 4,
    box.top + box.height / 4,
  );
  return (centre?.data[3] ?? 0) > 0 && top === canvas;
}

test.describe('Media BlurHash', () => {
  test.skip(!session.available, 'needs a Synapse homeserver');

  test('sends a photo with a BlurHash and previews media that is still loading', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const user = `blurhash-${runId}`;
    const pass = `blurhash-pass-${runId}`;
    const roomName = `BlurHash E2E ${runId}`;
    await registerUser(request, user, pass);
    const api = await apiLogin(request, hs, user, pass);
    const roomId = await createRoom(request, hs, api, roomName);

    await login(page, { available: true, hs, user, pass });
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: roomName }).first().click();
    await expect(page.locator('.scroll')).toBeVisible({ timeout: 15_000 });

    await page.getByTestId('composer-insert').click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('insert-attach').click();
    await (
      await chooser
    ).setFiles({
      name: 'gradient.png',
      mimeType: 'image/png',
      buffer: gradientPng(),
    });
    await expect(page.getByTestId('composer-pending')).toContainText(
      'gradient.png',
    );
    await page.getByTestId('composer-send').click();

    await expect
      .poll(() => latestImageInfo(request, hs, api, roomId), {
        timeout: 60_000,
      })
      .not.toBeNull();
    const info = await latestImageInfo(request, hs, api, roomId);
    const blurhash = info?.[BLURHASH_KEY];
    // 4 × 3 components: 4 characters plus 2 for each of the 12.
    expect(blurhash).toMatch(/^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{28}$/);
    expect(info?.['thumbnail_url']).toMatch(/^mxc:\/\//);

    // A video with the same hash, its poster being the photo's thumbnail: the poster box
    // stacks more layers over the preview than the image box does.
    const video = await request.put(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${runId}-video`,
      {
        headers: api.headers,
        data: {
          msgtype: 'm.video',
          body: 'clip.webm',
          url: 'mxc://localhost/never-played',
          info: {
            mimetype: 'video/webm',
            w: 800,
            h: 400,
            thumbnail_url: info?.['thumbnail_url'],
            thumbnail_info: info?.['thumbnail_info'],
            [BLURHASH_KEY]: blurhash,
          },
        },
      },
    );
    expect(video.ok()).toBe(true);

    // Reload with the media held back, so both rows are still loading when they render.
    let releaseMedia: () => void = () => undefined;
    const mediaHeld = new Promise<void>((resolve) => (releaseMedia = resolve));
    await page.route(/_matrix\/.*\/(download|thumbnail)\//, async (route) => {
      await mediaHeld;
      await route.continue();
    });
    await page.reload();

    const previews = page.getByTestId('media-blurhash');
    await expect(previews).toHaveCount(2, { timeout: 30_000 });
    for (const preview of await previews.all()) {
      await expect(preview).toBeVisible();
      await expect
        .poll(() => preview.evaluate(paintedAndOnTop), { timeout: 15_000 })
        .toBe(true);
    }

    releaseMedia();
    await expect(previews).toHaveCount(0, { timeout: 30_000 });
  });
});
