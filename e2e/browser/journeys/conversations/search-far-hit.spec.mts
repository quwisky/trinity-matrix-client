import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import { createRoom } from '../../support/space-journey.mts';

// A homeserver search hit the room has not loaded opens in "Message in context", a read-only
// snapshot from /context, instead of paging the live timeline back to it. The hit sits under
// 700 newer messages, beyond the ~600 the room's own jump would page back through, so only
// the context view can show it. Older messages above it make the panel scroll to it.
//
// Needs a Docker homeserver and self-skips otherwise.
const session = homeserverSession();
const FILLERS = 699;
const EARLIER = 5;
// The e2e Synapse allows 100 messages a second per user (burst 100).
const BATCH = 50;
// The room's own timeline, not the context panel's read-only list.
const ROOM_MSG =
  'trn-message-list:not(trn-message-context trn-message-list) .scroll .msg';

test.describe('Message in context', () => {
  test.skip(!session.available, 'needs a Docker homeserver');

  test('opens a search hit too far back to load, and returns to the results', async ({
    page,
    request,
  }) => {
    test.slow(); // seeds 705 messages over the API

    const hs = session.hs as string;
    const runId = `${testResourceId('run')}c`;
    const user = `context-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Context ${runId}`;
    const needle = 'zebrafinch';
    const marker = `the ${needle} sang ${runId}`;

    await registerUser(request, user, pass);
    const token = await request
      .post(`${hs}/_matrix/client/v3/login`, {
        data: {
          type: 'm.login.password',
          identifier: { type: 'm.id.user', user },
          password: pass,
        },
      })
      .then((r) => r.json())
      .then((j) => j.access_token as string);
    const headers = { Authorization: `Bearer ${token}` };
    const roomId = await createRoom(
      request,
      hs,
      { accessToken: token },
      roomName,
    );

    const send = (body: string, txn: string) =>
      sendWithRetry(`send ${txn}`, () =>
        request.put(
          `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txn}`,
          { headers, data: { msgtype: 'm.text', body } },
        ),
      );
    // Sent one at a time so they land in order around the marker.
    for (let n = 0; n < EARLIER; n++) {
      await send(`earlier ${n} ${runId}`, `${runId}-e${n}`);
    }
    await send(marker, `${runId}-marker`);
    for (let batch = 0; batch < FILLERS; batch += BATCH) {
      await Promise.all(
        Array.from({ length: Math.min(BATCH, FILLERS - batch) }, (_, n) =>
          send(`filler ${batch + n} ${runId}`, `${runId}-f${batch + n}`),
        ),
      );
    }

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    await expect(
      page
        .locator(ROOM_MSG, { hasText: `filler ${FILLERS - 1} ${runId}` })
        .first(),
    ).toBeVisible({ timeout: 30_000 });

    await page.keyboard.press('ControlOrMeta+f');
    await expect(page.getByTestId('header-search')).toBeFocused({
      timeout: 15_000,
    });
    await page.keyboard.type(needle);
    const query = page.getByPlaceholder('Search this conversation');
    await expect(query).toHaveValue(needle, { timeout: 15_000 });

    await page.getByRole('button', { name: 'Search all messages' }).click();
    const hit = page.getByTestId('result').filter({ hasText: needle });
    await expect(hit).toHaveCount(1, { timeout: 30_000 });
    await hit.click();

    const context = page.getByTestId('message-context');
    await expect(
      context.getByRole('heading', { name: 'Message in context' }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(context.getByText(marker)).toBeInViewport({ timeout: 30_000 });
    await expect(context.getByText(`earlier 0 ${runId}`)).toBeAttached();
    await expect(
      context.getByRole('button', { name: 'Open in room' }),
    ).toBeInViewport();
    // The live timeline never paged back to it.
    await expect(page.locator(ROOM_MSG, { hasText: marker })).toHaveCount(0);

    await context.getByRole('button', { name: 'Back to search' }).click();
    await expect(context).toBeHidden();
    await expect(query).toBeVisible();
    await expect(query).toHaveValue(needle);
    await expect(hit).toHaveCount(1);
    await expect(hit).toBeFocused();
  });
});
