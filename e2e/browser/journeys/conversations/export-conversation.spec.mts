import { readFile } from 'node:fs/promises';
import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  clickRowMenuItem,
  homeserverSession,
  login,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';

// Covers "Export conversation" (room ⋮ → overflow-export-conversation) in an encrypted room:
// the dialog warns that the file is not encrypted, and the downloaded plain-text file holds
// the decrypted messages oldest first, one per line, with a deleted one marked. The
// export reads `/messages` itself, so the file is the proof that it decrypted what it read.
// Needs a Synapse homeserver; self-skips.
const session = homeserverSession();

test.describe('Exporting a conversation', () => {
  test.skip(!session.available, 'needs a Synapse homeserver');

  test('writes an encrypted room to a plain-text file', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}ex`;
    const user = `export-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Export ${runId}`;
    const first = `the first message ${runId}`;
    const deleted = `a message to delete ${runId}`;
    const last = `the last message ${runId}`;

    await registerUser(request, user, pass);
    const { accessToken } = await passwordLogin(request, hs, user, pass);
    const { room_id: roomId } = await request
      .post(`${hs}/_matrix/client/v3/createRoom`, {
        headers: { Authorization: `Bearer ${accessToken}` },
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

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await page.getByTestId('rail-rooms').click();
    await page.locator('.channel', { hasText: roomName }).first().click();
    const composer = page.locator('textarea.composer__input').first();
    for (const text of [first, deleted, last]) {
      await composer.click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await expect(
        page.locator('.scroll .msg[data-mid^="$"]', { hasText: text }),
      ).toBeVisible({ timeout: 30_000 });
    }
    const row = page.locator('.scroll .msg[data-mid]', { hasText: deleted });
    const deletedId = await row.getAttribute('data-mid');
    await clickRowMenuItem(row, page.getByTestId('msg-delete'));
    await page.getByTestId('alert-confirm').click();
    await expect(
      page.locator(`.scroll .msg[data-mid="${deletedId}"]`),
    ).toContainText('(message deleted)', { timeout: 30_000 });

    await page.getByTestId('room-actions-overflow').click();
    await page.getByTestId('overflow-export-conversation').click();
    await expect(page.getByTestId('export-plaintext-warning')).toContainText(
      'Anyone who gets the file can read these messages',
    );
    await expect(page.getByTestId('export-undecryptable-note')).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-confirm').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(
      /^trinity-export-Export-.+-\d{4}-\d\d-\d\d\.txt$/,
    );

    const userId = `@${user}:`;
    const lines = (await readFile(await download.path(), 'utf8'))
      .trimEnd()
      .split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toMatch(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\] @/);
      expect(line).toContain(userId);
    }
    expect(lines[0].endsWith(`: ${first}`)).toBe(true);
    // Deleted on the server, an encrypted event no longer says it was a message.
    expect(lines[1].endsWith(': (deleted event)')).toBe(true);
    expect(lines[2].endsWith(`: ${last}`)).toBe(true);
    await expect(page.getByTestId('export-confirm')).toHaveCount(0);
  });
});
