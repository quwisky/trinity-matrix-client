import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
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
});
