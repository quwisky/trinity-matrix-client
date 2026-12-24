import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import {
  clickRowMenuItem,
  clickRowToolbar,
  login,
  homeserverSession,
  waitForSent,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';
import { isTuwunel } from '../../../support/homeserver/kind.mts';

/** The room's scroller: a thread panel brings a second message list with its own. */
const ROOM_SCROLL =
  'trn-message-list:not(trn-thread-view trn-message-list) .scroll';

// Covers the thread composer (data-testid="thread-view"): the room-scoped actions
// (poll/location/voice) are hidden there because they post to the main room,
// not the thread; and a slash command typed in a thread is parsed (`/me waves` sends an
// emote "waves", not the literal text). Needs a Synapse homeserver (Docker); self-skips.
const session = homeserverSession();

test.describe('Thread composer', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('hides room-scoped actions and parses slash commands in a thread', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}thr`;
    const user = `thr-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Thread ${runId}`;
    const rootBody = `thread root ${runId}`;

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
    await createRoom(request, hs, { accessToken: token }, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    // Send a message, then open a thread off it via the hover toolbar.
    const composer = page.getByTestId('composer-input');
    await composer.fill(rootBody);
    await composer.press('Enter');
    const row = page.locator(`${ROOM_SCROLL} .msg[data-mid]`, {
      hasText: rootBody,
    });
    await expect(row.first()).toBeVisible({ timeout: 20_000 });
    // A thread hangs off its root's event id, so the root has to be sent for real
    // first — "Reply in thread" is withheld from an unsent local echo (whose id is
    // only a `~txnId` placeholder the homeserver could never resolve).
    await waitForSent(row.first());
    await clickRowToolbar(
      row.first(),
      row.first().getByRole('button', { name: 'Reply in thread' }),
    );

    const thread = page.getByTestId('thread-view');
    await expect(thread).toBeVisible({ timeout: 15_000 });
    // The shared side-panel frame, not an overlay surface.
    await expect(thread).toHaveJSProperty('tagName', 'TRN-SIDE-PANEL');

    // The room-only actions (poll/location/voice) post to the main room, so the thread
    // composer never offers them. With only attach left its `+` is a plain attach button; it
    // is a menu where the homeserver can send later, which the E2E Synapse can.
    if (isTuwunel(session.kind)) {
      await expect(thread.getByTestId('composer-insert')).toHaveCount(0);
      await expect(thread.getByTestId('composer-insert-attach')).toBeVisible();
    } else {
      await thread.getByTestId('composer-insert').click();
      await expect(page.getByTestId('insert-attach')).toBeVisible();
      await expect(page.getByTestId('insert-send-later')).toBeVisible();
      for (const roomOnly of [
        'insert-poll',
        'insert-location',
        'insert-voice',
      ]) {
        await expect(page.getByTestId(roomOnly)).toHaveCount(0);
      }
      await page.keyboard.press('Escape');
    }

    // A slash command is parsed in the thread: `/me waves` sends an emote "waves".
    const threadInput = thread.getByTestId('composer-input');
    await threadInput.fill('/me waves');
    await threadInput.press('Enter');

    await expect(
      thread.locator('.msg', { hasText: 'waves' }).first(),
    ).toBeVisible({ timeout: 20_000 });
    // The command was interpreted, not sent as literal text.
    await expect(thread).not.toContainText('/me waves');

    // The shared Phase 3 treatment reaches the thread surface too: its composer is the same
    // integrated bordered field and its read-only/message rows consume the message body role.
    await expect(thread.getByTestId('composer-field')).toHaveCSS(
      'border-top-style',
      'solid',
    );
    await expect(thread.locator('.msg__text', { hasText: 'waves' })).toHaveCSS(
      'font-size',
      '16px',
    );
  });

  // The thread panel is the one place the indicator sits in a NON-flex parent
  // (`.thread__footer` is a plain block), so it is where a layout assumption carried over
  // from the two lists would break. Measured in a real engine because jsdom applies no
  // CSS and cannot see a collapsed slot at all.
  test('reserves the typing row space in the thread panel too', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}tht`;
    const user = `tht-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Thread ${runId}`;
    const rootBody = `root ${runId}`;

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
    await createRoom(request, hs, { accessToken: token }, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    const composer = page.getByTestId('composer-input');
    await composer.fill(rootBody);
    await composer.press('Enter');
    const row = page.locator(`${ROOM_SCROLL} .msg[data-mid]`, {
      hasText: rootBody,
    });
    await expect(row.first()).toBeVisible({ timeout: 20_000 });
    await waitForSent(row.first());
    await clickRowToolbar(
      row.first(),
      row.first().getByRole('button', { name: 'Reply in thread' }),
    );

    const thread = page.getByTestId('thread-view');
    await expect(thread).toBeVisible({ timeout: 15_000 });

    // The HOST, not `.typing-slot`, and against a real threshold rather than `> 0`. The slot
    // is a block child that generates its own box whatever the host does, and with the
    // reservation gone it still measures its own 6px of padding — so `> 0` on either element
    // passes on a broken tree, which is what the first version of this test did.
    //
    // A reserved row is one 1.2rem line plus 6px ≈ 25px. Losing `min-height` collapses it to
    // that 6px, so 20px separates the two with room for font-metric drift.
    const idle = await thread
      .locator('trn-typing-indicator')
      .evaluate((element) => element.getBoundingClientRect().height);

    expect(idle).toBeGreaterThan(20);

    // And it does not announce: the list behind it carries the same room-scoped names.
    await expect(thread.getByTestId('typing-status')).toHaveCount(0);
  });

  test('keeps a thread draft when the thread changes mid-edit', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}thd`;
    const user = `thd-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Thread ${runId}`;
    const rootA = `root A ${runId}`;
    const rootB = `root B ${runId}`;
    const reply = `reply A ${runId}`;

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
    await createRoom(request, hs, { accessToken: token }, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    const composer = page.getByTestId('composer-input');
    const rows = {} as Record<string, ReturnType<Page['locator']>>;
    for (const body of [rootA, rootB]) {
      await composer.fill(body);
      await composer.press('Enter');
      rows[body] = page
        .locator(`${ROOM_SCROLL} .msg[data-mid]`, { hasText: body })
        .first();
      await expect(rows[body]).toBeVisible({ timeout: 20_000 });
      await waitForSent(rows[body]);
    }
    const openThread = (body: string) =>
      clickRowToolbar(
        rows[body],
        rows[body].getByRole('button', { name: 'Reply in thread' }),
      );

    await openThread(rootA);
    const thread = page.getByTestId('thread-view');
    const threadInput = thread.getByTestId('composer-input');
    await expect(threadInput).toBeVisible({ timeout: 15_000 });
    await threadInput.fill(reply);
    await threadInput.press('Enter');
    const replyRow = thread.locator('.msg[data-mid]', { hasText: reply });
    await expect(replyRow.first()).toBeVisible({ timeout: 20_000 });
    await waitForSent(replyRow.first());

    // A half-typed reply is thread A's draft; editing then takes over the box.
    await threadInput.fill('draft A');
    await clickRowMenuItem(replyRow.first(), page.getByTestId('msg-edit'));
    await expect(threadInput).toHaveValue(reply);

    await openThread(rootB);
    await openThread(rootA);

    await expect(threadInput).toHaveValue('draft A');
  });

  test('keeps the edit open with the typed text when a thread edit is refused', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}thf`;
    const user = `thf-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Thread ${runId}`;
    const root = `root ${runId}`;
    const reply = `reply ${runId}`;
    const fixed = `fixed ${runId}`;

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
    await createRoom(request, hs, { accessToken: token }, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    const composer = page.getByTestId('composer-input');
    await composer.fill(root);
    await composer.press('Enter');
    const rootRow = page
      .locator(`${ROOM_SCROLL} .msg[data-mid]`, { hasText: root })
      .first();
    await expect(rootRow).toBeVisible({ timeout: 20_000 });
    await waitForSent(rootRow);
    await clickRowToolbar(
      rootRow,
      rootRow.getByRole('button', { name: 'Reply in thread' }),
    );

    const thread = page.getByTestId('thread-view');
    const threadInput = thread.getByTestId('composer-input');
    await expect(threadInput).toBeVisible({ timeout: 15_000 });
    await threadInput.fill(reply);
    await threadInput.press('Enter');
    const sentReply = thread
      .locator('.msg[data-mid]', { hasText: reply })
      .first();
    await expect(sentReply).toBeVisible({ timeout: 20_000 });
    await waitForSent(sentReply);
    // By id, as the row's text is what this journey is about.
    const replyRow = thread.locator(
      `.msg[data-mid="${await sentReply.getAttribute('data-mid')}"]`,
    );

    // The homeserver refuses every send from here on, so the edit is refused.
    await page.route('**/_matrix/client/**/send/m.room.message/**', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ errcode: 'M_FORBIDDEN', error: 'refused' }),
      }),
    );
    await clickRowMenuItem(replyRow, page.getByTestId('msg-edit'));
    await expect(threadInput).toHaveValue(reply);
    await threadInput.fill(fixed);
    await threadInput.press('Enter');

    await expect(page.getByText('Could not edit the message.')).toBeVisible({
      timeout: 15_000,
    });
    await expect(threadInput).toHaveValue(fixed);
    const cancelEdit = thread.getByRole('button', { name: 'Cancel edit' });
    await expect(cancelEdit).toBeVisible();

    // Nothing reached the server, so the row and the room's preview stay on what it has.
    await expect(replyRow.getByText(reply)).toBeVisible();
    await expect(replyRow.getByText(fixed)).toHaveCount(0);
    await expect(replyRow.getByTestId('msg-edited')).toHaveCount(0);
    await expect(rootRow.locator('trn-message-thread-summary')).toContainText(
      reply,
    );

    const toastBox = await page
      .locator('[data-sonner-toast]', {
        hasText: 'Could not edit the message.',
      })
      .boundingBox();
    const composerBox = await threadInput.boundingBox();
    expect(toastBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(composerBox!.y);

    // Cancelling keeps the row, and editing again starts from the server's text.
    await cancelEdit.click();
    await expect(replyRow.getByText(reply)).toBeVisible();
    await expect(replyRow.getByTestId('msg-edited')).toHaveCount(0);
    await clickRowMenuItem(replyRow, page.getByTestId('msg-edit'));
    await expect(threadInput).toHaveValue(reply);

    // The server takes the retry.
    await page.unroute('**/_matrix/client/**/send/m.room.message/**');
    await threadInput.fill(fixed);
    await threadInput.press('Enter');
    await expect(replyRow.getByText(fixed)).toBeVisible({ timeout: 15_000 });
    await expect(replyRow.getByTestId('msg-edited')).toBeVisible();
    await expect(cancelEdit).toHaveCount(0);
  });
});
