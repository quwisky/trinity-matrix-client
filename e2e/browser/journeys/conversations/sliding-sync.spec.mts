import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  seedPreference,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { createEncryptedRoom } from '../../support/encryption-journey.mts';
import { sendWithRetry } from '../../support/cs-api.mts';

// "Faster sync (sliding sync)" (Settings › Experimental): with the flag on, an account on a
// homeserver that advertises MSC4186 syncs through the sliding sync endpoint and never
// through /v3/sync; on a server that does not, it keeps classic /sync. Which branch runs is
// read from /versions, so the same journey passes on Tuwunel and on Synapse.
const session = homeserverSession();
const FLAG_KEY = 'trinity.flags.sliding-sync';
const FEATURE = 'org.matrix.simplified_msc3575';
const ROOMS = 25;

test.describe('Sliding sync', () => {
  test.skip(!session.available, 'needs a Matrix homeserver');

  test('syncs on the server-advertised protocol and shows every room', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}ss`;
    const user = `sliding-sync-${runId}`;
    const pass = `${user}-pass`;

    const versions = (await (
      await request.get(`${hs}/_matrix/client/versions`)
    ).json()) as { unstable_features?: Record<string, boolean> };
    const advertised = versions.unstable_features?.[FEATURE] === true;

    await registerUser(request, user, pass);
    const account = await passwordLogin(request, hs, user, pass);
    const headers = { Authorization: `Bearer ${account.accessToken}` };
    const names: string[] = [];
    for (let i = 0; i < ROOMS; i += 1) {
      const name = `Sliding ${runId} ${String(i).padStart(2, '0')}`;
      names.push(name);
      await sendWithRetry(`create room ${i}`, () =>
        request.post(`${hs}/_matrix/client/v3/createRoom`, {
          headers,
          data: { name, preset: 'private_chat' },
        }),
      );
    }
    const encryptedName = `Sliding encrypted ${runId}`;
    const encryptedRoomId = await createEncryptedRoom(
      request,
      hs,
      account,
      encryptedName,
    );

    const syncPaths: string[] = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (/\/sync$/.test(pathname)) {
        syncPaths.push(`${req.method()} ${pathname}`);
      }
    });
    await seedPreference(page, FLAG_KEY, 'true');
    await login(page, { available: true, hs, user, pass } as HomeserverSession);

    await page.getByTestId('rail-rooms').click();
    for (const name of names) {
      await expect(
        page.locator('.channel', { hasText: name }).first(),
      ).toBeVisible({ timeout: 30_000 });
    }

    const slidingSync = syncPaths.filter((p) => p.includes(FEATURE));
    const classicSync = syncPaths.filter((p) => p.endsWith('/v3/sync'));
    if (advertised) {
      expect(slidingSync.some((p) => p.startsWith('POST'))).toBe(true);
      expect(classicSync).toEqual([]);
    } else {
      expect(slidingSync).toEqual([]);
      expect(classicSync.length).toBeGreaterThan(0);
    }

    // Encrypted round trip: a message typed in the app is sent as ciphertext the API reader
    // sees, and it decrypts again after the app restarts on the same sync protocol.
    const text = `sliding sync secret ${runId}`;
    await page.locator('.channel', { hasText: encryptedName }).first().click();
    const composer = page.locator('textarea.composer__input').first();
    await composer.click();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    const shown = page.locator('.scroll .msg[data-mid^="$"]', {
      hasText: text,
    });
    await expect(shown).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(async () => {
        const res = await request.get(
          `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(encryptedRoomId)}/messages?dir=b&limit=10`,
          { headers },
        );
        const { chunk } = (await res.json()) as {
          chunk?: { type: string; content: Record<string, unknown> }[];
        };
        return (chunk ?? []).some(
          (e) =>
            e.type === 'm.room.encrypted' &&
            !JSON.stringify(e.content).includes(text),
        );
      })
      .toBe(true);

    await page.reload();
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: encryptedName }).first().click();
    await expect(shown).toBeVisible({ timeout: 30_000 });
  });
});
