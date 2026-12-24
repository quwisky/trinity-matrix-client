import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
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
// Then the same room as a web page: the file is opened in a page of its own, which must show
// the messages, carry its Content-Security-Policy and ask the network for nothing.
// Needs a Synapse homeserver; self-skips.
const session = homeserverSession();

test.describe('Exporting a conversation', () => {
  test.skip(!session.available, 'needs a Synapse homeserver');

  test('writes an encrypted room to a plain-text file and to a web page', async ({
    page,
    request,
    context,
  }, testInfo) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}ex`;
    const user = `export-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Export ${runId}`;
    const first = `the first message ${runId}`;
    const deleted = `a message to delete ${runId}`;
    const last = `the last message ${runId}`;
    const hidden = `the hidden words ${runId}`;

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
    for (const text of [first, deleted, last, `/spoiler ${hidden}`]) {
      await composer.click();
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await expect(
        page.locator('.scroll .msg[data-mid^="$"]', {
          hasText: text.replace('/spoiler ', ''),
        }),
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
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line).toMatch(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\] @/);
      expect(line).toContain(userId);
    }
    expect(lines[0].endsWith(`: ${first}`)).toBe(true);
    // Deleted on the server, an encrypted event no longer says it was a message.
    expect(lines[1].endsWith(': (deleted event)')).toBe(true);
    expect(lines[2].endsWith(`: ${last}`)).toBe(true);
    await expect(page.getByTestId('export-confirm')).toHaveCount(0);

    await page.getByTestId('room-actions-overflow').click();
    await page.getByTestId('overflow-export-conversation').click();
    await page.getByTestId('export-format-html').click();
    const htmlDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('export-confirm').click();
    const htmlDownload = await htmlDownloadPromise;
    expect(htmlDownload.suggestedFilename()).toMatch(
      /^trinity-export-Export-.+-\d{4}-\d\d-\d\d\.html$/,
    );

    const exported = await context.newPage();
    const requests: string[] = [];
    exported.on('request', (r) => requests.push(r.url()));
    // Under its own name: a browser reads a file as a page by its extension.
    const saved = testInfo.outputPath(htmlDownload.suggestedFilename());
    await htmlDownload.saveAs(saved);
    const fileUrl = pathToFileURL(saved).href;
    await exported.goto(fileUrl);
    await expect(exported.locator('h1')).toHaveText(roomName);
    await expect(exported.locator('h2')).toHaveCount(1);
    const articles = exported.locator('article');
    await expect(articles).toHaveCount(4);
    await expect(articles.nth(0)).toContainText(first);
    await expect(articles.nth(0).locator('header')).toContainText(userId);
    await expect(articles.nth(1)).toContainText('(deleted event)');
    await expect(articles.nth(2)).toContainText(last);
    // The policy names the one stylesheet by its hash; the border below proves it matched.
    await expect(
      exported.locator('meta[http-equiv="Content-Security-Policy"]'),
    ).toHaveAttribute(
      'content',
      /^default-src 'none'; style-src 'sha256-[A-Za-z0-9+/]{43}='; base-uri 'none'; form-action 'none'$/,
    );
    await expect(exported.locator('script')).toHaveCount(0);
    // The inline stylesheet applied, and the page loaded nothing but itself.
    await expect(exported.locator('h2')).toHaveCSS(
      'border-bottom-style',
      'solid',
    );
    expect(requests).toEqual([fileUrl]);
    // The policy is in force: a script added to the page does not run.
    const ran = await exported
      .evaluate(() => {
        const script = document.createElement('script');
        script.textContent = 'window.__ran = true';
        document.head.append(script);
        return (window as { __ran?: boolean }).__ran === true;
      })
      .catch(() => false);
    expect(ran).toBe(false);
    await expect(articles.nth(0).locator('header b')).toHaveCSS(
      'font-weight',
      '700',
    );
    // A spoiler stays hidden until pointed at or focused, also where the system forces its
    // own colours, and always in print.
    const spoilerText = exported.locator('.mx-spoiler > span');
    await expect(spoilerText).toHaveText(hidden);
    await expect(spoilerText).toBeHidden();
    await exported.emulateMedia({ forcedColors: 'active' });
    await expect(spoilerText).toBeHidden();
    await exported.locator('.mx-spoiler').focus();
    await expect(spoilerText).toBeVisible();
    await exported.emulateMedia({ forcedColors: 'none', media: 'print' });
    await expect(spoilerText).toBeHidden();
    await exported.close();
  });
});
