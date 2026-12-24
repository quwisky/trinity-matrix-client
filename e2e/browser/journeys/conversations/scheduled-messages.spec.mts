import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  clickRowToolbar,
  homeserverSession,
  login,
  waitForSent,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { isTuwunel } from '../../../support/homeserver/kind.mts';

// Covers Send later, in the composer's + menu, in an encrypted room: the homeserver holds the message as an MSC4140
// delayed event, encrypted when it is scheduled, and the room lists it with Send now, Edit
// and Cancel. Needs a homeserver with delayed events, which the E2E Synapse config turns on.
const session = homeserverSession();

test.describe('Scheduled messages', () => {
  test.skip(
    !session.available || isTuwunel(session.kind),
    'needs a Synapse homeserver',
  );

  test('schedules, sends now, edits and cancels a message in an encrypted room', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}sm`;
    const user = `scheduled-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Scheduled ${runId}`;
    const sentNow = `sent ahead of time ${runId}`;
    const cancelled = `never sent ${runId}`;
    const edited = `rewritten ${runId}`;

    await registerUser(request, user, pass);
    const { accessToken } = await passwordLogin(request, hs, user, pass);
    const headers = { Authorization: `Bearer ${accessToken}` };
    const { room_id: roomId } = await request
      .post(`${hs}/_matrix/client/v3/createRoom`, {
        headers,
        data: {
          name: roomName,
          preset: 'private_chat',
          initial_state: [
            {
              type: 'm.room.encryption',
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' },
            },
          ],
        },
      })
      .then((r) => r.json());
    expect(roomId).toBeTruthy();
    const held = (): Promise<
      { type: string; content: unknown; delay: number }[]
    > =>
      request
        .get(
          `${hs}/_matrix/client/unstable/org.matrix.msc4140/delayed_events`,
          { headers },
        )
        .then((r) => r.json())
        .then((body) => body.delayed_events ?? body.scheduled ?? []);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: roomName }).first().click();
    const composer = page.locator('textarea.composer__input').first();
    const bar = page.getByTestId('scheduled-messages');
    const sendLater = page.getByTestId('insert-send-later');
    const openSendLater = async (text: string) => {
      await composer.click();
      await page.keyboard.type(text);
      await page.getByTestId('composer-insert').click();
      await sendLater.click();
    };

    // Nothing to schedule yet: the entry is there, but cannot open an empty dialog.
    await page.getByTestId('composer-insert').click();
    await expect(sendLater).toBeDisabled();
    await page.keyboard.press('Escape');

    const schedule = async (text: string) => {
      await openSendLater(text);
      await expect(page.getByTestId('schedule-message-note')).toContainText(
        'It is encrypted now',
      );
      await page.getByTestId('schedule-message-confirm').click();
      await expect(bar).toContainText('1 scheduled message');
      await expect(composer).toHaveValue('');
      await expect(composer).toBeFocused();
    };

    await schedule(sentNow);
    // The homeserver holds ciphertext only.
    const [delayed, ...others] = await held();
    expect(others).toHaveLength(0);
    expect(delayed?.type).toBe('m.room.encrypted');
    expect(JSON.stringify(delayed)).not.toContain(sentNow);

    await page.getByTestId('scheduled-messages-toggle').click();
    await expect(page.getByTestId('scheduled-message')).toContainText(sentNow);
    await page.getByTestId('scheduled-message-send-now').click();
    await expect(
      page.locator('.scroll .msg[data-mid^="$"]', { hasText: sentNow }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(bar).toHaveCount(0);

    // A spoiler, which only an exact edit keeps hidden.
    await schedule(`/spoiler ${cancelled}`);
    const [{ delay: firstDelay }] = await held();

    // Edit changes the text and, through a preset, the time: the homeserver holds one message,
    // the new one.
    await page.getByTestId('scheduled-message-edit').click();
    const text = page.getByTestId('schedule-message-text');
    await expect(text).toHaveValue(`/spoiler ${cancelled}`);
    await text.fill(`/spoiler ${edited}`);
    const at = page.getByTestId('schedule-message-at');
    await at.fill(
      // Any other time than an hour from now, which is what the preset must restore.
      `${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T00:00`,
    );
    const before = await at.inputValue();
    await page.getByTestId('schedule-message-preset-inAnHour').click();
    await expect(at).not.toHaveValue(before);
    await page.getByTestId('schedule-message-confirm').click();
    await expect(page.getByTestId('scheduled-message')).toContainText(edited);
    await expect(bar).toContainText('1 scheduled message');
    const afterEdit = await held();
    expect(afterEdit).toHaveLength(1);
    expect(afterEdit[0]?.type).toBe('m.room.encrypted');
    expect(afterEdit[0]?.delay).not.toBe(firstDelay);

    // Saved, it is a new row, so focus goes to the list's toggle; it is still a spoiler.
    await expect(page.getByTestId('scheduled-messages-toggle')).toBeFocused();
    await page.getByTestId('scheduled-message-edit').click();
    await expect(text).toHaveValue(`/spoiler ${edited}`);
    await page.keyboard.press('Escape');

    await page.getByTestId('scheduled-message-cancel').click();
    await expect(bar).toHaveCount(0);
    expect(await held()).toHaveLength(0);
    await expect(
      page.locator('.scroll .msg', { hasText: cancelled }),
    ).toHaveCount(0);
    await expect(page.locator('.scroll .msg', { hasText: edited })).toHaveCount(
      0,
    );

    // The E2E homeserver holds a message for a day at most.
    await openSendLater(cancelled);
    const inThreeDays = new Date(Date.now() + 3 * 86_400_000);
    await page
      .getByTestId('schedule-message-at')
      .fill(`${inThreeDays.toISOString().slice(0, 10)}T12:00`);
    await expect(page.getByTestId('schedule-message-error')).toContainText(
      'does not hold messages that long',
    );
    await expect(page.getByTestId('schedule-message-confirm')).toBeDisabled();

    // Closing the dialog without scheduling keeps the text and gives the box focus back.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('schedule-message-confirm')).toHaveCount(0);
    await expect(composer).toHaveValue(cancelled);
    await expect(composer).toBeFocused();
  });

  // A reply and a thread message are scheduled with their relation, which the homeserver
  // must read although the room is encrypted: it puts a thread message in its thread. Both
  // are left to be sent at their time, and a second member is asked what arrived.
  test('schedules a reply and a thread message, which arrive as such', async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}sr`;
    const user = `scheduled-${runId}`;
    const reader = `reader-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Scheduled replies ${runId}`;
    const target = `lunch tomorrow ${runId}`;
    const reply = `yes to lunch ${runId}`;
    // Not the message replied to: the SDK shows a reply to a thread's root in no timeline.
    const root = `what to bring ${runId}`;
    const threaded = `bring the menu ${runId}`;

    await registerUser(request, user, pass);
    await registerUser(request, reader, pass);
    const { accessToken } = await passwordLogin(request, hs, user, pass);
    const readerLogin = await passwordLogin(request, hs, reader, pass);
    const headers = { Authorization: `Bearer ${accessToken}` };
    const readerHeaders = {
      Authorization: `Bearer ${readerLogin.accessToken}`,
    };
    const { room_id: roomId } = await request
      .post(`${hs}/_matrix/client/v3/createRoom`, {
        headers,
        data: {
          name: roomName,
          preset: 'private_chat',
          invite: [readerLogin.userId],
          initial_state: [
            {
              type: 'm.room.encryption',
              state_key: '',
              content: { algorithm: 'm.megolm.v1.aes-sha2' },
            },
          ],
        },
      })
      .then((r) => r.json());
    expect(roomId).toBeTruthy();
    const joined = await request.post(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`,
      { headers: readerHeaders, data: {} },
    );
    expect(joined.ok()).toBe(true);
    type Relation = {
      rel_type?: string;
      event_id?: string;
      is_falling_back?: boolean;
      'm.in_reply_to'?: { event_id: string };
    };
    type Held = { type: string; content: { 'm.relates_to'?: Relation } };
    const held = (): Promise<Held[]> =>
      request
        .get(
          `${hs}/_matrix/client/unstable/org.matrix.msc4140/delayed_events`,
          { headers },
        )
        .then((r) => r.json())
        .then((body) => body.delayed_events ?? body.scheduled ?? []);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: roomName }).first().click();
    const room = page.locator(
      'trn-message-list:not(trn-thread-view trn-message-list)',
    );
    const composer = room.getByTestId('composer-input');
    await composer.fill(target);
    await composer.press('Enter');
    const row = room.locator('.scroll .msg[data-mid]', { hasText: target });
    await waitForSent(row.first());
    const targetId = await row.first().getAttribute('data-mid');
    await composer.fill(root);
    await composer.press('Enter');
    const rootRow = room.locator('.scroll .msg[data-mid]', { hasText: root });
    await waitForSent(rootRow.first());
    const rootId = await rootRow.first().getAttribute('data-mid');

    // The dialog's field holds minutes: the first full minute that leaves time to schedule both.
    const at = await page.evaluate(() => {
      const date = new Date(Date.now() + 45_000);
      date.setMinutes(date.getMinutes() + 1, 0, 0);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
    });
    const scheduleAt = async () => {
      await page.getByTestId('insert-send-later').click();
      await page.getByTestId('schedule-message-at').fill(at);
      await page.getByTestId('schedule-message-confirm').click();
      await expect(page.getByTestId('schedule-message-confirm')).toHaveCount(0);
    };

    // A reply: Send later is offered with the reply banner open, and takes the reply with it.
    await clickRowToolbar(
      row.first(),
      row.first().getByRole('button', { name: 'Reply', exact: true }),
    );
    await expect(room.locator('.composer__banner')).toBeVisible();
    await composer.fill(reply);
    await room.getByTestId('composer-insert').click();
    await scheduleAt();
    await expect(composer).toHaveValue('');
    await expect(room.locator('.composer__banner')).toHaveCount(0);

    // A thread message, from the thread's own composer.
    await clickRowToolbar(
      rootRow.first(),
      rootRow.first().getByRole('button', { name: 'Reply in thread' }),
    );
    const thread = page.getByTestId('thread-view');
    const threadInput = thread.getByTestId('composer-input');
    await threadInput.fill(threaded);
    await thread.getByTestId('composer-insert').click();
    await scheduleAt();
    await expect(threadInput).toHaveValue('');

    // The homeserver holds ciphertext, with each relation where it can read it.
    const relations = (await held()).map((event) => {
      expect(event.type).toBe('m.room.encrypted');
      expect(JSON.stringify(event)).not.toContain(runId);
      return event.content['m.relates_to'];
    });
    expect(relations).toHaveLength(2);
    expect(relations).toContainEqual({
      'm.in_reply_to': { event_id: targetId },
    });
    expect(relations).toContainEqual({
      rel_type: 'm.thread',
      event_id: rootId,
      is_falling_back: true,
      'm.in_reply_to': { event_id: rootId },
    });

    // The thread's list has its own message; the room's has both, each with its context.
    const threadBar = thread.getByTestId('scheduled-messages');
    const roomBar = room.getByTestId('scheduled-messages');
    await expect(threadBar).toContainText('1 scheduled message');
    await expect(roomBar).toContainText('2 scheduled messages');
    await thread.getByTestId('scheduled-messages-toggle').click();
    await expect(thread.getByTestId('scheduled-message')).toContainText(
      threaded,
    );
    await expect(thread.getByTestId('scheduled-message-thread')).toHaveCount(0);
    await room.getByTestId('scheduled-messages-toggle').click();
    const rows = room.getByTestId('scheduled-message');
    await expect(
      rows.filter({ hasText: reply }).getByTestId('scheduled-message-reply'),
    ).toContainText(/Replying to .+: lunch tomorrow/);
    await expect(rows.filter({ hasText: threaded })).toContainText(
      'In a thread',
    );
    // Edit opens a reply on its own words and keeps it a reply.
    await rows
      .filter({ hasText: reply })
      .getByTestId('scheduled-message-edit')
      .click();
    await expect(page.getByTestId('schedule-message-text')).toHaveValue(reply);
    await page.keyboard.press('Escape');

    // Nothing sends them but the homeserver, at their time.
    await expect(roomBar).toHaveCount(0, { timeout: 150_000 });
    await expect(threadBar).toHaveCount(0);
    const sentReply = room.locator('.scroll .msg[data-mid^="$"]', {
      hasText: reply,
    });
    await expect(sentReply).toBeVisible({ timeout: 30_000 });
    await expect(sentReply.locator('trn-message-reply-preview')).toContainText(
      target,
    );
    await expect(
      thread.locator('.msg[data-mid^="$"]', { hasText: threaded }),
    ).toBeVisible({ timeout: 30_000 });
    // In the room it is only counted under its root, not a row of its own.
    await expect(rootRow.first()).toContainText('1 reply');
    await expect(
      room.locator('.scroll .msg[data-mid]', { hasText: threaded }),
    ).toHaveCount(1);

    // What the other member is sent: a reply in the room and a message in the thread.
    const received: { content: { 'm.relates_to'?: Relation } }[] = await request
      .get(
        `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=20`,
        { headers: readerHeaders },
      )
      .then((r) => r.json())
      .then((body) => body.chunk);
    const receivedRelations = received.map(
      (event) => event.content['m.relates_to'],
    );
    expect(receivedRelations).toContainEqual({
      'm.in_reply_to': { event_id: targetId },
    });
    expect(receivedRelations).toContainEqual(
      expect.objectContaining({ rel_type: 'm.thread', event_id: rootId }),
    );
    const inThread: { chunk: unknown[] } = await request
      .get(
        `${hs}/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(rootId as string)}/m.thread`,
        { headers: readerHeaders },
      )
      .then((r) => r.json());
    expect(inThread.chunk).toHaveLength(1);
  });
});
