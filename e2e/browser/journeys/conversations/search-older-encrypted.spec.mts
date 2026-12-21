import {
  testResourceId,
  test,
  expect,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import {
  clickRowToolbar,
  homeserverSession,
  login,
  waitForSent,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createEncryptedRoom } from '../../support/encryption-journey.mts';

// An encrypted room's search reads only the loaded messages until "Search older messages"
// reads the rest of the room on this device. The oldest message and a thread reply just after
// it are found by that scan only: one opens in "Message in context", the other in its thread,
// and neither joins the live timeline.
//
// The messages go through the app's composer, the only encrypted sender the suite has, so the
// room holds FILLERS + 3 messages, not 700. After a reload the room loads at most the sync
// store's 50 latest events (initialSyncLimit is 20), plus a page or two to fill the view;
// 150 newer messages keep both targets well out of that.
//
// Needs a Docker homeserver and self-skips otherwise.
const session = homeserverSession();
const FILLERS = 150;
/** The room's own timeline, not the context or thread panel's list. */
const ROOM_MSG =
  'trn-message-list:not(trn-message-context trn-message-list):not(trn-thread-view trn-message-list) .scroll .msg';

/** Send one message from the room's or a thread's composer, once its send control allows. */
async function send(scope: Page | Locator, body: string): Promise<void> {
  const composer = scope.getByTestId('composer-input');
  await composer.fill(body);
  await expect(scope.getByTestId('composer-send')).toBeEnabled({
    timeout: 20_000,
  });
  await composer.press('Enter');
  await expect(composer).toHaveValue('', { timeout: 20_000 });
}

test.describe('Searching older messages in an encrypted room', () => {
  test.skip(!session.available, 'needs a Docker homeserver');

  test('finds old messages and thread replies on this device only', async ({
    page,
    request,
  }) => {
    test.slow(); // sends FILLERS + 3 encrypted messages through the composer

    const hs = session.hs as string;
    const runId = `${testResourceId('run')}oe`;
    const user = `older-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Older ${runId}`;
    const needle = 'zebrafinch';
    const marker = `the ${needle} sang ${runId}`;
    const threadNeedle = 'kingfisher';
    const rootBody = `thread root ${runId}`;
    const reply = `a ${threadNeedle} dived ${runId}`;
    const newest = `filler ${FILLERS - 1} ${runId}`;

    await registerUser(request, user, pass);
    const account = await passwordLogin(request, hs, user, pass);
    await createEncryptedRoom(request, hs, account, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    await send(page, marker);
    await send(page, rootBody);
    const root = page.locator(ROOM_MSG, { hasText: rootBody }).first();
    await waitForSent(root);
    await clickRowToolbar(
      root,
      root.getByRole('button', { name: 'Reply in thread' }),
    );
    const thread = page.getByTestId('thread-view');
    await expect(thread).toBeVisible({ timeout: 15_000 });
    await send(thread, reply);
    await waitForSent(thread.locator('.msg[data-mid]', { hasText: reply }));
    await thread.getByRole('button', { name: 'Close thread' }).click();
    await expect(thread).toBeHidden();

    for (let n = 0; n < FILLERS; n++) {
      await send(page, `filler ${n} ${runId}`);
    }
    await waitForSent(page.locator(ROOM_MSG, { hasText: newest }).first());

    // A fresh start loads only the latest messages; this device keeps the keys.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openRoom(page, roomName);
    const live = page.locator(ROOM_MSG);
    await expect(live.filter({ hasText: newest }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(live.filter({ hasText: marker })).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+f');
    const header = page.getByTestId('header-search');
    await expect(header).toBeFocused({ timeout: 15_000 });
    await header.fill(needle);
    const query = page.getByPlaceholder('Search this conversation');
    await expect(query).toHaveValue(needle, { timeout: 15_000 });

    await expect(page.getByTestId('older-search-idle')).toHaveText(
      /^Encrypted room — searching the [\d,]+ loaded messages only\.$/,
      { timeout: 15_000 },
    );
    const hit = page.getByTestId('result').filter({ hasText: needle });
    await expect(hit).toHaveCount(0);
    await expect(page.getByText('No results')).toBeVisible();

    // Counted once the view has stopped filling: a page of history that lands after the
    // count would read as the scan leaking into the timeline.
    let liveRows = -1;
    await expect
      .poll(
        async () => {
          const before = liveRows;
          liveRows = await live.count();
          return (
            liveRows === before &&
            (await page.locator('.load-older').count()) === 0
          );
        },
        { intervals: [1_000], timeout: 30_000 },
      )
      .toBe(true);
    await page.getByRole('button', { name: 'Search older messages' }).click();
    const status = page.getByTestId('older-search-status');
    await expect(status).toHaveText(
      /^Searched the whole room · [\d,]+ messages\.$/,
      { timeout: 90_000 },
    );
    await expect(page.getByTestId('older-search-unreadable')).toHaveCount(0);
    await expect(hit).toHaveCount(1);
    // The scan read history into memory, not into the room's timeline.
    await expect(live).toHaveCount(liveRows);
    await expect(live.filter({ hasText: marker })).toHaveCount(0);

    await hit.click();
    const context = page.getByTestId('message-context');
    await expect(
      context.getByRole('heading', { name: 'Message in context' }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(context.getByText(marker)).toBeInViewport({ timeout: 30_000 });
    await expect(live.filter({ hasText: marker })).toHaveCount(0);

    await context.getByRole('button', { name: 'Back to search' }).click();
    await expect(context).toBeHidden();
    await expect(query).toHaveValue(needle);
    await expect(hit).toHaveCount(1);
    await expect(hit).toBeFocused();

    // The finished scan answers the next query too: a reply inside a thread.
    await query.fill(threadNeedle);
    const threadHit = page
      .getByTestId('result')
      .filter({ hasText: threadNeedle });
    await expect(threadHit).toHaveCount(1, { timeout: 15_000 });
    await expect(live.filter({ hasText: reply })).toHaveCount(0);
    await threadHit.click();
    await expect(thread).toBeVisible({ timeout: 15_000 });
    await expect(thread.getByText(reply)).toBeInViewport({ timeout: 30_000 });
  });
});
