import { test, expect, testResourceId, type Page } from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// Writing with an input method, as for Japanese, Chinese and Korean. Chromium's own
// composition is driven over CDP, so the page gets the real composition events and a keydown
// that says it belongs to the input method.
const session = homeserverSession();

type CDPSession = Awaited<
  ReturnType<ReturnType<Page['context']>['newCDPSession']>
>;

/** Type `text` into the input method without committing it. */
const compose = (cdp: CDPSession, text: string) =>
  cdp.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });

/** The Escape that closes the candidate window: the page sees it, but it is not for the page. */
const escapeInCandidates = (cdp: CDPSession) =>
  cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 229,
  });

test.describe('Composer with an input method', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('keeps the reply on the candidate Escape and mentions the composed name', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const readerUser = `ime-reader-${runId}`;
    const roomName = `Input method ${runId}`;
    await registerUser(request, readerUser, `${readerUser}-pass`);
    const reader = await apiLogin(
      request,
      hs,
      readerUser,
      `${readerUser}-pass`,
    );
    const roomId = await createRoom(request, hs, reader, roomName);
    const room = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
    // Alphabetically first, so an unfiltered menu would pick Aki.
    for (const name of ['Aki', '田中']) {
      const user = `ime-${name === 'Aki' ? 'aki' : 'tanaka'}-${runId}`;
      await registerUser(request, user, `${user}-pass`);
      const member = await apiLogin(request, hs, user, `${user}-pass`);
      await request.put(
        `${hs}/_matrix/client/v3/profile/${encodeURIComponent(member.userId)}/displayname`,
        { headers: member.headers, data: { displayname: name } },
      );
      await request.post(`${room}/invite`, {
        headers: reader.headers,
        data: { user_id: member.userId },
      });
      await request.post(`${room}/join`, { headers: member.headers });
      await request.put(`${room}/send/m.room.message/ime-${user}`, {
        headers: member.headers,
        data: { msgtype: 'm.text', body: `Hello from ${name}` },
      });
    }

    await login(page, {
      available: true,
      hs,
      user: readerUser,
      pass: `${readerUser}-pass`,
    });
    await openRoom(page, roomName);
    const cdp = await page.context().newCDPSession(page);
    const input = page.getByTestId('composer-input');
    const banner = page.locator('.composer__banner');

    const row = page
      .locator('.msg')
      .filter({ hasText: 'Hello from 田中' })
      .last();
    await row.hover();
    await row.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(banner).toContainText('Replying to');

    await input.focus();
    await compose(cdp, 'にほん');
    await escapeInCandidates(cdp);
    await expect(input).toHaveValue('にほん');
    await expect(banner).toContainText('Replying to');
    // The input method is done, so Escape is the page's again.
    await compose(cdp, '');
    await page.keyboard.press('Escape');
    await expect(banner).toHaveCount(0);

    await input.fill('');
    await page.keyboard.type('@');
    const menu = page.getByTestId('mention-autocomplete');
    await expect(menu).toContainText('Aki');
    await compose(cdp, '田中');
    await cdp.send('Input.insertText', { text: '田中' });
    await expect(menu).toContainText('田中');
    await expect(menu).not.toContainText('Aki');
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue(/田中/);
    await expect(input).not.toHaveValue(/Aki/);
  });
});
