import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  seedPreference,
} from '../../../support/app.mts';
import {
  apiLogin,
  passwordLogin,
  registerUser,
} from '../../../support/account.mts';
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
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}`;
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

    // Sync requests to the homeserver, kept per phase: before and after the reload.
    const syncPaths = { launch: [] as string[], reload: [] as string[] };
    let phase: keyof typeof syncPaths = 'launch';
    page.on('request', (req) => {
      if (!req.url().startsWith(hs)) return;
      const { pathname } = new URL(req.url());
      if (/\/sync$/.test(pathname)) {
        syncPaths[phase].push(`${req.method()} ${pathname}`);
      }
    });
    const expectSyncPath = (paths: string[]) => {
      const slidingSync = paths.filter((p) => p.includes(FEATURE));
      const classicSync = paths.filter((p) => p.endsWith('/v3/sync'));
      if (advertised) {
        expect(slidingSync.some((p) => p.startsWith('POST'))).toBe(true);
        expect(classicSync).toEqual([]);
      } else {
        expect(slidingSync).toEqual([]);
        expect(classicSync.length).toBeGreaterThan(0);
      }
    };
    await seedPreference(page, FLAG_KEY, 'true');
    await login(page, { available: true, hs, user, pass });

    await page.getByTestId('rail-rooms').click();
    for (const name of names) {
      await expect(
        page.locator('.channel', { hasText: name }).first(),
      ).toBeVisible({ timeout: 30_000 });
    }

    expectSyncPath(syncPaths.launch);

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

    // The event the app sent, read back through the API, is ciphertext.
    const sentId = await shown.getAttribute('data-mid');
    await expect
      .poll(async () => {
        const res = await request.get(
          `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(encryptedRoomId)}/event/${encodeURIComponent(sentId as string)}`,
          { headers },
        );
        const event = (await res.json()) as {
          type?: string;
          content?: Record<string, unknown>;
        };
        return (
          event.type === 'm.room.encrypted' &&
          !JSON.stringify(event.content).includes(text)
        );
      })
      .toBe(true);

    // Someone else's message: its room key reaches this device through the sliding sync
    // to-device and e2ee extensions, so the plaintext only shows if those work.
    const peerUser = `sliding-peer-${runId}`;
    const peerPass = `${peerUser}-pass`;
    await registerUser(request, peerUser, peerPass);
    const peer = await apiLogin(request, hs, peerUser, peerPass);
    const roomPath = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(encryptedRoomId)}`;
    await sendWithRetry('invite peer', () =>
      request.post(`${roomPath}/invite`, {
        headers,
        data: { user_id: peer.userId },
      }),
    );
    await sendWithRetry('peer joins', () =>
      request.post(`${roomPath}/join`, { headers: peer.headers, data: {} }),
    );
    const peerContext = await browser.newContext();
    try {
      const peerPage = await peerContext.newPage();
      await login(peerPage, {
        available: true,
        hs,
        user: peerUser,
        pass: peerPass,
      });
      await peerPage.getByTestId('rail-rooms').click();
      await peerPage
        .locator('.channel', { hasText: encryptedName })
        .first()
        .click();
      const peerText = `sliding sync from another user ${runId}`;
      const peerComposer = peerPage.locator('textarea.composer__input').first();
      await peerComposer.click();
      await peerPage.keyboard.type(peerText);
      await peerPage.keyboard.press('Enter');
      await expect(
        page.locator('.scroll .msg[data-mid^="$"]', { hasText: peerText }),
      ).toBeVisible({ timeout: 60_000 });
    } finally {
      await peerContext.close();
    }

    phase = 'reload';
    await page.reload();
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: encryptedName }).first().click();
    await expect(shown).toBeVisible({ timeout: 30_000 });
    expectSyncPath(syncPaths.reload);
  });
});
