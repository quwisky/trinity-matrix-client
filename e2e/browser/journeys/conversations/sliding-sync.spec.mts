import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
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
    const runId = testResourceId('run');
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

// With the flag on and sliding sync advertised, the account keeps its rooms between
// launches: they show before the server answers, show with the server unreachable, and
// the events sent while the app was closed arrive without a gap.
test.describe('Sliding sync, rooms kept between launches', () => {
  test.skip(!session.available, 'needs a Matrix homeserver');
  // The two list tests share one account so Synapse's room-creation limit is paid once.
  test.describe.configure({ mode: 'serial' });

  const hs = session.hs as string;
  const SLIDING_SYNC = `**/${FEATURE}/sync*`;

  const skipUnlessAdvertised = async (request: APIRequestContext) => {
    const versions = (await (
      await request.get(`${hs}/_matrix/client/versions`)
    ).json()) as { unstable_features?: Record<string, boolean> };
    test.skip(
      versions.unstable_features?.[FEATURE] !== true,
      'the homeserver does not advertise sliding sync',
    );
  };

  const roomApi = (roomId: string) =>
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;

  const signIn = async (
    page: Page,
    user: string,
    pass: string,
  ): Promise<void> => {
    await seedPreference(page, FLAG_KEY, 'true');
    await login(page, { available: true, hs, user, pass });
  };

  // The snapshot database holds every saved room, so a reload starts from it.
  const waitForSnapshot = (page: Page, user: string, rooms: number) =>
    expect
      .poll(
        () =>
          page.evaluate(
            async ([localpart, wanted]) => {
              const dbs = await indexedDB.databases();
              const name = dbs
                .map((d) => d.name ?? '')
                .find((n) =>
                  n.startsWith(`trinity-sliding-sync:@${localpart}:`),
                );
              if (!name) return false;
              const db = await new Promise<IDBDatabase>((resolve, reject) => {
                const req = indexedDB.open(name);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
              });
              try {
                if (!db.objectStoreNames.contains('rooms')) return false;
                const count = await new Promise<number>((resolve, reject) => {
                  const req = db
                    .transaction('rooms', 'readonly')
                    .objectStore('rooms')
                    .count();
                  req.onsuccess = () => resolve(req.result);
                  req.onerror = () => reject(req.error);
                });
                return count >= wanted;
              } finally {
                db.close();
              }
            },
            [user, rooms] as const,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);

  const channel = (page: Page, name: string) =>
    page.locator('.channel', { hasText: name }).first();

  const expectRooms = async (page: Page, names: string[], timeout: number) => {
    await page.getByTestId('rail-rooms').click();
    for (const name of names) {
      await expect(channel(page, name)).toBeVisible({ timeout });
    }
  };

  let listAccount:
    Promise<{ user: string; pass: string; names: string[] }> | undefined;
  const accountWithRooms = (request: APIRequestContext) =>
    (listAccount ??= (async () => {
      const runId = testResourceId('run');
      const user = `sliding-saved-${runId}`;
      const pass = `${user}-pass`;
      await registerUser(request, user, pass);
      const account = await passwordLogin(request, hs, user, pass);
      const names: string[] = [];
      for (let i = 0; i < ROOMS; i += 1) {
        const name = `Saved ${runId} ${String(i).padStart(2, '0')}`;
        names.push(name);
        await sendWithRetry(`create room ${i}`, () =>
          request.post(`${hs}/_matrix/client/v3/createRoom`, {
            headers: { Authorization: `Bearer ${account.accessToken}` },
            data: { name, preset: 'private_chat' },
          }),
        );
      }
      return { user, pass, names };
    })());

  test('shows saved rooms before the first sliding response', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const { user, pass, names } = await accountWithRooms(request);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    await waitForSnapshot(page, user, ROOMS);

    let released = false;
    let reloaded = false;
    let firstUrl: string | undefined;
    // The old page can poll until the reload commits; only the reloaded page's first request counts.
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) reloaded = true;
    });
    await page.route(SLIDING_SYNC, async (route) => {
      if (reloaded) firstUrl ??= route.request().url();
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      released = true;
      await route.continue().catch(() => undefined);
    });
    // The saved thread support stands in for /versions, so the rooms don't wait for it either.
    let versionsReleased = false;
    await page.route('**/_matrix/client/versions', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      versionsReleased = true;
      await route.continue().catch(() => undefined);
    });
    await page.reload();
    await expectRooms(page, names, 10_000);
    expect(released).toBe(false);
    expect(versionsReleased).toBe(false);
    // The first request, not a later poll, carries the saved connection position.
    await expect.poll(() => firstUrl).toMatch(/[?&]pos=/);
  });

  test("starts from the snapshot when the server can't be reached", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const { user, pass, names } = await accountWithRooms(request);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    await waitForSnapshot(page, user, ROOMS);

    await page
      .context()
      .route(`${new URL(hs).origin}/**`, (route) =>
        route.abort('internetdisconnected'),
      );
    await page.reload();
    await expectRooms(page, names, 30_000);
    expect(new URL(page.url()).pathname).not.toMatch(/login|error/);
    await expect
      .poll(() => page.locator('.channel').count())
      .toBeGreaterThanOrEqual(ROOMS);
  });

  test('catches up on messages sent while closed, without a gap', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const runId = testResourceId('run');
    const user = `sliding-gap-${runId}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);
    const me = await passwordLogin(request, hs, user, pass);
    const peerUser = `sliding-gap-peer-${runId}`;
    await registerUser(request, peerUser, `${peerUser}-pass`);
    const peer = await apiLogin(request, hs, peerUser, `${peerUser}-pass`);
    const name = `Sliding gap ${runId}`;
    const created = await sendWithRetry('create room', () =>
      request.post(`${hs}/_matrix/client/v3/createRoom`, {
        headers: { Authorization: `Bearer ${me.accessToken}` },
        data: { name, preset: 'private_chat', invite: [peer.userId] },
      }),
    );
    const { room_id: roomId } = (await created.json()) as { room_id: string };
    await sendWithRetry('peer joins', () =>
      request.post(`${roomApi(roomId)}/join`, {
        headers: peer.headers,
        data: {},
      }),
    );

    await signIn(page, user, pass);
    await page.getByTestId('rail-rooms').click();
    await channel(page, name).click();
    await waitForSnapshot(page, user, 1);
    const context = page.context();
    await page.close();

    for (let i = 1; i <= 60; i += 1) {
      await sendWithRetry(`send m${i}`, () =>
        request.put(
          `${roomApi(roomId)}/send/m.room.message/gap-${runId}-${i}`,
          {
            headers: peer.headers,
            data: { msgtype: 'm.text', body: `m${i}` },
          },
        ),
      );
    }

    const reopened = await context.newPage();
    const firstSliding = reopened.waitForRequest(SLIDING_SYNC);
    await reopened.goto('/rooms');
    // The catch-up runs on the saved connection, not a fresh one.
    const resumedRequest = await firstSliding;
    expect(resumedRequest.url()).toMatch(/[?&]pos=/);
    // Accepted, not answered with M_UNKNOWN_POS and replaced by a fresh connection.
    expect((await resumedRequest.response())?.status()).toBe(200);
    await reopened.getByTestId('rail-rooms').click();
    await channel(reopened, name).click();

    const seen = new Set<number>();
    const messages = reopened.locator('.scroll .msg[data-mid^="$"]');
    for (let step = 0; step < 60 && seen.size < 60; step += 1) {
      const window = (await messages.allInnerTexts())
        .map((text) => /^m(\d+)$/m.exec(text)?.[1])
        .filter((n): n is string => n !== undefined)
        .map(Number);
      // Each window of the timeline is consecutive: a hole would skip a number.
      window.forEach((n, i) => {
        if (i > 0) expect(n).toBe(window[i - 1] + 1);
        seen.add(n);
      });
      await reopened
        .locator('.scroll')
        .first()
        .evaluate((el) => {
          el.scrollTop = 0;
        });
      await reopened.waitForTimeout(500);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 60 }, (_, i) => i + 1),
    );
  });

  test('decrypts an encrypted message sent while closed', async ({
    page,
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const runId = testResourceId('run');
    const user = `sliding-closed-${runId}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);
    const me = await passwordLogin(request, hs, user, pass);
    const peerUser = `sliding-closed-peer-${runId}`;
    const peerPass = `${peerUser}-pass`;
    await registerUser(request, peerUser, peerPass);
    const peer = await apiLogin(request, hs, peerUser, peerPass);
    const name = `Sliding closed ${runId}`;
    const roomId = await createEncryptedRoom(request, hs, me, name);
    await sendWithRetry('invite peer', () =>
      request.post(`${roomApi(roomId)}/invite`, {
        headers: { Authorization: `Bearer ${me.accessToken}` },
        data: { user_id: peer.userId },
      }),
    );
    await sendWithRetry('peer joins', () =>
      request.post(`${roomApi(roomId)}/join`, {
        headers: peer.headers,
        data: {},
      }),
    );

    await signIn(page, user, pass);
    await page.getByTestId('rail-rooms').click();
    await channel(page, name).click();
    await waitForSnapshot(page, user, 1);
    const context = page.context();
    await page.close();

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
      await channel(peerPage, name).click();
      const text = `sent while closed ${runId}`;
      await peerPage.locator('textarea.composer__input').first().click();
      await peerPage.keyboard.type(text);
      await peerPage.keyboard.press('Enter');
      await expect(
        peerPage.locator('.scroll .msg[data-mid^="$"]', { hasText: text }),
      ).toBeVisible({ timeout: 60_000 });

      const reopened = await context.newPage();
      const firstSliding = reopened.waitForRequest(SLIDING_SYNC);
      await reopened.goto('/rooms');
      // The message arrives on the saved connection, not a fresh one.
      const resumedRequest = await firstSliding;
      expect(resumedRequest.url()).toMatch(/[?&]pos=/);
      // Accepted, not answered with M_UNKNOWN_POS and replaced by a fresh connection.
      expect((await resumedRequest.response())?.status()).toBe(200);
      await reopened.getByTestId('rail-rooms').click();
      await channel(reopened, name).click();
      await expect(
        reopened.locator('.scroll .msg[data-mid^="$"]', { hasText: text }),
      ).toBeVisible({ timeout: 60_000 });
    } finally {
      await peerContext.close();
    }
  });
});
