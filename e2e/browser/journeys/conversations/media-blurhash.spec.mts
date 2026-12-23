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
// (MSC2448, `xyz.amorgan.blurhash`), which other clients draw while the image loads.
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

test.describe('Media BlurHash', () => {
  test.skip(!session.available, 'needs a Synapse homeserver');

  test('sends a photo with a BlurHash in its info', async ({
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
    // 4 × 3 components: 4 characters plus 2 for each of the 12.
    expect(info?.[BLURHASH_KEY]).toMatch(
      /^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]{28}$/,
    );
    expect(info?.['thumbnail_url']).toMatch(/^mxc:\/\//);
  });
});
