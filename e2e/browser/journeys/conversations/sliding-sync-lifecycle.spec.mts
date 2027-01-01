import {
  test,
  expect,
  testResourceId,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import { nextTestResourceId } from '../../../support/namespace.mts';
import type { ApiUser } from '../../../support/account.mts';
import { readPreference } from '../../../support/app.mts';
import {
  openNeedsAttention,
  openSettingsSection,
} from '../../../support/journeys/navigation.mts';
import { sendComposerLines } from '../../../support/message-composer.mts';
import {
  addAccountViaUi,
  expectWorkspaceAccount,
} from '../../support/multi-account-journey.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  FEATURE,
  FLAG_KEY,
  SLIDING_SYNC,
  channel,
  expectRooms,
  registerWithRooms,
  roomApi,
  savedRoom,
  session,
  signIn,
  skipUnlessAdvertised,
  snapshotDatabaseNames,
  snapshotRoomIds,
  waitForSnapshot,
} from '../../support/sliding-sync-journey.mts';

// How an account on the "Faster sync (sliding sync)" flag starts when its saved connection
// has expired, when the server stops advertising sliding sync, when the flag is turned off,
// with two accounts at once, and after a room was left while the app was closed and rejoined.
const ROOMS = 3;
const ROOM_SCROLL =
  'trn-message-list:not(trn-thread-view trn-message-list) .scroll';

const hasPos = (url: string) => /[?&]pos=/.test(url);

/** The sync requests `page` sends to the homeserver, by protocol, as their access tokens. */
function recordSyncRequests(page: Page) {
  const hs = session.hs as string;
  const requests = { sliding: [] as string[], classic: [] as string[] };
  page.on('request', (req) => {
    if (!req.url().startsWith(hs)) return;
    const { pathname } = new URL(req.url());
    const token = req.headers()['authorization'] ?? '';
    if (pathname.endsWith(`/${FEATURE}/sync`)) requests.sliding.push(token);
    if (pathname.endsWith('/v3/sync')) requests.classic.push(token);
  });
  return requests;
}

/**
 * Expects the account that pressed Switch to stay on classic sync: after its first classic
 * request, its classic syncs go on and none of its syncs uses sliding sync. Another account
 * may stay on sliding sync.
 */
async function expectSwitchedToClassic(
  page: Page,
  requests: ReturnType<typeof recordSyncRequests>,
) {
  await expect
    .poll(() => requests.classic.length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  const switched = requests.classic[0];
  expect(switched).toMatch(/^Bearer /);
  requests.classic.length = 0;
  requests.sliding.length = 0;
  await expect
    .poll(() => requests.classic.length, { timeout: 45_000 })
    .toBeGreaterThan(0);
  // A sliding sync loop left running would have sent its next request by now.
  await page.waitForTimeout(3_000);
  expect(requests.sliding.filter((token) => token === switched)).toEqual([]);
}

async function expectClassicSyncOnly(
  requests: ReturnType<typeof recordSyncRequests>,
) {
  await expect.poll(() => requests.classic.length).toBeGreaterThan(0);
  expect(requests.sliding).toEqual([]);
}

/**
 * Holds every message send until released. The pending message is outgoing work, which a
 * switch to classic sync or a restart waits for (at most five seconds) before it acts.
 */
async function holdSends(
  page: Page,
): Promise<{ isHeld: () => boolean; release: () => void }> {
  let held = false;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/send/m.room.message/**', async (route) => {
    held = true;
    await released;
    await route.fallback().catch(() => undefined);
  });
  return { isHeld: () => held, release };
}

/** Sends a message from the composer of `room` that stays on its way until released. */
async function sendHeldMessage(page: Page, room: string): Promise<() => void> {
  const sends = await holdSends(page);
  await channel(page, room).click();
  await sendComposerLines(page, [`Held ${testResourceId('message')}`]);
  await expect.poll(sends.isHeld).toBe(true);
  return sends.release;
}

/** The faster-sync cards in the Needs attention list. */
const slidingSyncCards = (list: Locator) =>
  list.getByRole('article', { name: 'Faster sync stopped' });

/** Answers `/versions` as a server that no longer advertises sliding sync. */
async function dropSlidingSyncFromVersions(page: Page): Promise<void> {
  await page.route(
    `${new URL(session.hs as string).origin}/_matrix/client/versions`,
    async (route) => {
      const response = await route.fetch();
      const versions = (await response.json()) as {
        unstable_features?: Record<string, boolean>;
      };
      delete versions.unstable_features?.[FEATURE];
      await route.fulfill({ response, json: versions });
    },
  );
}

/** Answers the first request that continues the saved connection as a server that forgot it. */
async function forgetSavedConnection(page: Page): Promise<() => boolean> {
  let forgotten = false;
  await page.route(SLIDING_SYNC, async (route) => {
    if (forgotten || !hasPos(route.request().url())) return route.fallback();
    forgotten = true;
    await route.fulfill({
      status: 400,
      json: { errcode: 'M_UNKNOWN_POS', error: 'Unknown position' },
    });
  });
  return () => forgotten;
}

/** Holds the first sliding sync request that `matches` until released. */
async function holdSlidingRequest(
  page: Page,
  matches: (url: string) => boolean,
): Promise<{ isHeld: () => boolean; release: () => void }> {
  let held = false;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(SLIDING_SYNC, async (route) => {
    if (!held && matches(route.request().url())) {
      held = true;
      await released;
    }
    await route.fallback().catch(() => undefined);
  });
  return { isHeld: () => held, release };
}

/** Sends a message through the API and waits until `page` shows it in that room. */
async function expectMessageArrives(
  page: Page,
  request: APIRequestContext,
  sender: ApiUser,
  room: { roomId: string; name: string },
): Promise<void> {
  const text = `Sent after the start ${testResourceId('message')}`;
  await sendWithRetry('send message', () =>
    request.put(
      `${roomApi(room.roomId)}/send/m.room.message/${testResourceId('txn')}`,
      { headers: sender.headers, data: { msgtype: 'm.text', body: text } },
    ),
  );
  await channel(page, room.name).click();
  await expect(
    page.locator('.scroll .msg[data-mid^="$"]', { hasText: text }),
  ).toBeVisible({ timeout: 30_000 });
}

test.describe('Sliding sync lifecycle', () => {
  test.skip(!session.available, 'needs a Matrix homeserver');

  const hs = session.hs as string;

  test('keeps the saved rooms when the server has forgotten the connection', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, me, rooms } = await registerWithRooms(
      request,
      'expired',
      ROOMS,
    );
    const names = rooms.map((room) => room.name);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    await waitForSnapshot(page, user, ROOMS);
    const context = page.context();
    await page.close();

    const reopened = await context.newPage();
    // Held so the saved rooms can be checked between the expiry and the fresh answer.
    const freshRequest = await holdSlidingRequest(
      reopened,
      (url) => !hasPos(url),
    );
    const wasForgotten = await forgetSavedConnection(reopened);
    const freshResponse = reopened.waitForResponse(
      (res) => res.url().includes(`/${FEATURE}/sync`) && !hasPos(res.url()),
    );
    await reopened.goto('/rooms');

    await expect.poll(freshRequest.isHeld).toBe(true);
    expect(wasForgotten()).toBe(true);
    await expectRooms(reopened, names, 10_000);
    freshRequest.release();
    expect((await freshResponse).status()).toBe(200);

    await expectMessageArrives(reopened, request, me, rooms[0]);
    for (const name of names) {
      await expect(reopened.locator('.channel', { hasText: name })).toHaveCount(
        1,
      );
    }
  });

  test('uses classic sync when /versions does not advertise sliding sync', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, rooms } = await registerWithRooms(
      request,
      'fallback',
      ROOMS,
    );
    await dropSlidingSyncFromVersions(page);
    const requests = recordSyncRequests(page);
    await signIn(page, user, pass);

    await expectRooms(
      page,
      rooms.map((room) => room.name),
      30_000,
    );
    await expectClassicSyncOnly(requests);
    await expect(page.getByTestId('inbox-error')).toHaveCount(0);
    // The status bar's alert region is always mounted, and empty while nothing blocks.
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(
      0,
    );
  });

  test('offers classic sync when the server stops advertising sliding sync, and the switch outlives the list', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, rooms } = await registerWithRooms(
      request,
      'dropped',
      ROOMS,
    );
    const names = rooms.map((room) => room.name);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    await waitForSnapshot(page, user, ROOMS);

    // The remembered start resumes at once; the background /versions check finds it gone.
    await dropSlidingSyncFromVersions(page);
    await page.reload();
    await expectRooms(page, names, 30_000);
    // Keeps the switch waiting, so it is still running when the list is reopened.
    const releaseSend = await sendHeldMessage(page, names[0]);
    const list = await openNeedsAttention(page);
    const card = slidingSyncCards(list);
    await expect(card).toContainText(
      "Faster sync isn't available on this server any more.",
      { timeout: 30_000 },
    );

    const requests = recordSyncRequests(page);
    await card.getByRole('button', { name: 'Switch to classic sync' }).click();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await openNeedsAttention(page);
    await expect(card).toContainText('Switching…');
    await expect(
      card.getByRole('button', { name: /Switching/ }),
    ).toHaveAttribute('aria-disabled', 'true');
    releaseSend();
    await expectSwitchedToClassic(page, requests);
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expectRooms(page, names, 30_000);
  });

  test('keeps restarting Trinity after the Needs attention list closes', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, rooms } = await registerWithRooms(
      request,
      'restart',
      1,
    );
    const names = rooms.map((room) => room.name);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    await waitForSnapshot(page, user, 1);

    await dropSlidingSyncFromVersions(page);
    await page.reload();
    await expectRooms(page, names, 30_000);
    const releaseSend = await sendHeldMessage(page, names[0]);
    const list = await openNeedsAttention(page);
    const card = slidingSyncCards(list);
    await expect(card).toBeVisible({ timeout: 30_000 });

    await card.getByRole('button', { name: 'Restart Trinity Chat' }).click();
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await openNeedsAttention(page);
    await expect(card).toContainText('Restarting…');
    const reloaded = page.waitForEvent('load');
    releaseSend();
    await reloaded;
    await expectRooms(page, names, 30_000);
  });

  test('lists both of two accounts that lost sliding sync and moves one to classic sync', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const first = await registerWithRooms(request, 'dropped-a', 1);
    const second = await registerWithRooms(request, 'dropped-b', 1);
    await signIn(page, first.user, first.pass);
    await addAccountViaUi(page, hs, second.user, second.pass);
    await expectWorkspaceAccount(page, second.user);
    await expectRooms(page, [second.rooms[0].name], 30_000);
    await waitForSnapshot(page, first.user, 1);
    await waitForSnapshot(page, second.user, 1);

    await dropSlidingSyncFromVersions(page);
    await page.reload();
    await expectRooms(page, [second.rooms[0].name], 30_000);
    const list = await openNeedsAttention(page);
    const cards = slidingSyncCards(list);
    const named = (account: { me: ApiUser }) =>
      cards.filter({
        hasText: `Faster sync isn't available for ${account.me.userId} any more.`,
      });
    await expect(named(second)).toBeVisible({ timeout: 30_000 });
    await expect(named(first)).toBeVisible({ timeout: 30_000 });
    await expect(cards).toHaveCount(2);

    const requests = recordSyncRequests(page);
    await named(second)
      .getByRole('button', { name: 'Switch to classic sync' })
      .click();
    await expectSwitchedToClassic(page, requests);
    await expect(named(second)).toHaveCount(0, { timeout: 30_000 });
    // The other account's card is untouched: still listed, its switch not started.
    const otherSwitch = named(first).getByRole('button', {
      name: 'Switch to classic sync',
    });
    await expect(otherSwitch).toBeVisible();
    await expect(otherSwitch).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expectWorkspaceAccount(page, second.user);
    await expectRooms(page, [second.rooms[0].name], 30_000);

    await openNeedsAttention(page);
    await named(first)
      .getByRole('button', { name: 'Dismiss: Faster sync stopped' })
      .click();
    await expect(cards).toHaveCount(0);
  });

  test('returns to classic sync after the switch is turned off', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, rooms } = await registerWithRooms(
      request,
      'switch-off',
      ROOMS,
    );
    const names = rooms.map((room) => room.name);
    const firstStart = recordSyncRequests(page);
    await signIn(page, user, pass);
    await expectRooms(page, names, 30_000);
    expect(firstStart.sliding.length).toBeGreaterThan(0);
    expect(firstStart.classic).toEqual([]);

    await openSettingsSection(page, 'experimental');
    await page
      .getByRole('switch', { name: 'Faster sync (sliding sync)' })
      .click();
    await page
      .locator('trn-alert-dialog', { hasText: 'Turn off sliding sync?' })
      .getByTestId('alert-confirm')
      .click();
    await expect.poll(() => readPreference(page, FLAG_KEY)).toBe('false');
    const context = page.context();
    await page.close();

    const reopened = await context.newPage();
    const nextStart = recordSyncRequests(reopened);
    await reopened.goto('/rooms');
    await expectRooms(reopened, names, 30_000);
    await expectClassicSyncOnly(nextStart);
    await expect
      .poll(() => snapshotDatabaseNames(reopened, user), { timeout: 15_000 })
      .toEqual([]);
  });

  test('files thread replies into their thread on two accounts', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await skipUnlessAdvertised(request);
    const first = await registerWithRooms(request, 'threads-a', 1);
    const second = await registerWithRooms(request, 'threads-b', 1);
    const requests = recordSyncRequests(page);
    const slidingTokens = new Set<string>();
    page.on('request', (req) => {
      if (req.url().startsWith(hs) && req.url().includes(`/${FEATURE}/sync`)) {
        slidingTokens.add(req.headers()['authorization'] ?? '');
      }
    });

    await signIn(page, first.user, first.pass);
    await addAccountViaUi(page, hs, second.user, second.pass);
    // Counted only from here, so both accounts are shown to sync at once.
    slidingTokens.clear();
    await expect.poll(() => slidingTokens.size, { timeout: 60_000 }).toBe(2);
    expect(requests.classic).toEqual([]);

    for (const account of [second, first]) {
      await page.getByTestId('user-menu-trigger').click();
      await page
        .getByTestId('account-row')
        .filter({ hasText: account.me.userId })
        .click();
      await expectWorkspaceAccount(page, account.user);
      const [room] = account.rooms;
      await expectRooms(page, [room.name], 30_000);
      await channel(page, room.name).click();

      const send = async (txnId: string, content: Record<string, unknown>) => {
        const response = await sendWithRetry(txnId, () =>
          request.put(`${roomApi(room.roomId)}/send/m.room.message/${txnId}`, {
            headers: account.me.headers,
            data: content,
          }),
        );
        return ((await response.json()) as { event_id: string }).event_id;
      };
      const rootId = await send(nextTestResourceId('txn'), {
        msgtype: 'm.text',
        body: 'Thread root',
      });
      const replyId = await send(nextTestResourceId('txn'), {
        msgtype: 'm.text',
        body: 'Thread reply',
        'm.relates_to': {
          rel_type: 'm.thread',
          event_id: rootId,
          is_falling_back: true,
          'm.in_reply_to': { event_id: rootId },
        },
      });

      const root = page.locator(`${ROOM_SCROLL} .msg[data-mid="${rootId}"]`);
      const summary = root.getByTestId('message-thread-summary');
      await expect(summary).toBeVisible({ timeout: 30_000 });
      await expect(
        page.locator(`${ROOM_SCROLL} .msg[data-mid="${replyId}"]`),
      ).toHaveCount(0);
      await summary.click();
      await expect(
        page.getByTestId('thread-view').locator(`.msg[data-mid="${replyId}"]`),
      ).toBeVisible({ timeout: 30_000 });
    }
  });

  // A resumed connection hears of the leave from the server; a fresh one never mentions the
  // room, so it is pruned once the room list is covered.
  for (const connection of ['resumed', 'expired'] as const) {
    test(`drops a room left while the app was closed, then saves it whole on rejoin (${connection} connection)`, async ({
      page,
      request,
    }) => {
      test.setTimeout(180_000);
      await skipUnlessAdvertised(request);
      const { user, pass, me, rooms } = await registerWithRooms(
        request,
        `left-${connection}`,
        ROOMS,
      );
      const [left, ...kept] = rooms;
      // A public room with another member stays joinable after the user leaves it.
      const friend = await registerWithRooms(
        request,
        `left-${connection}-friend`,
        0,
      );
      await sendWithRetry('make room public', () =>
        request.put(`${roomApi(left.roomId)}/state/m.room.join_rules/`, {
          headers: me.headers,
          data: { join_rule: 'public' },
        }),
      );
      await sendWithRetry('friend joins', () =>
        request.post(`${roomApi(left.roomId)}/join`, {
          headers: friend.me.headers,
          data: {},
        }),
      );
      await signIn(page, user, pass);
      await expectRooms(
        page,
        rooms.map((room) => room.name),
        30_000,
      );
      await waitForSnapshot(page, user, ROOMS);
      const context = page.context();
      await page.close();

      await sendWithRetry('leave room', () =>
        request.post(`${roomApi(left.roomId)}/leave`, {
          headers: me.headers,
          data: {},
        }),
      );

      const reopened = await context.newPage();
      if (connection === 'expired') await forgetSavedConnection(reopened);
      const firstRequest = await holdSlidingRequest(reopened, () => true);
      const resumedResponse =
        connection === 'resumed'
          ? reopened.waitForResponse(
              (res) =>
                res.url().includes(`/${FEATURE}/sync`) && hasPos(res.url()),
            )
          : null;
      await reopened.goto('/rooms');
      // Before the server answers, the left room still shows from the snapshot.
      await expect.poll(firstRequest.isHeld).toBe(true);
      await expectRooms(
        reopened,
        rooms.map((room) => room.name),
        30_000,
      );
      firstRequest.release();
      if (resumedResponse) expect((await resumedResponse).status()).toBe(200);
      // Once a later message shows, the server's answer about the left room has been processed.
      await expectMessageArrives(reopened, request, me, kept[0]);
      await expect(
        reopened.locator('.channel', { hasText: left.name }),
      ).toHaveCount(0);
      for (const room of kept) {
        await expect(channel(reopened, room.name)).toBeVisible();
      }
      await expect
        .poll(async () => (await snapshotRoomIds(reopened, user)).sort())
        .toEqual(kept.map((room) => room.roomId).sort());

      // Rejoined while open: the saved copy must be whole, or a restart replays it unnamed.
      await sendWithRetry('rejoin room', () =>
        request.post(`${roomApi(left.roomId)}/join`, {
          headers: me.headers,
          data: {},
        }),
      );
      await expect(channel(reopened, left.name)).toBeVisible({
        timeout: 30_000,
      });
      await expect
        .poll(() => savedRoom(reopened, user, left.roomId), {
          timeout: 30_000,
        })
        .toEqual({
          name: left.name,
          stateTypes: expect.arrayContaining(['m.room.create']),
        });
      await reopened.reload();
      await expectRooms(reopened, [left.name], 30_000);
    });
  }
});
