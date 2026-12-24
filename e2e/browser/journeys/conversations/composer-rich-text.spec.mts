import { testResourceId, test, expect } from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import {
  closeSettings,
  openSettingsSection,
} from '../../../support/journeys/navigation.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// The experimental rich-text composer, end to end: the switch turns it on, formatting is
// written without markdown syntax, the mention menu works on the editor's caret, and the
// other member receives the same event the markdown composer would have sent.
const session = homeserverSession();

interface ReceivedMessage {
  body: string;
  formatted_body?: string;
  'm.mentions'?: { user_ids?: string[] };
}

test.describe('Rich-text composer', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('formats, mentions and sends what the other member receives as HTML', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}r`;
    const readerUser = `rich-reader-${runId}`;
    const memberUser = `rich-member-${runId}`;
    const memberName = `Robin${runId}`;
    const roomName = `Rich text E2E ${runId}`;
    await registerUser(request, readerUser, `${readerUser}-pass`);
    await registerUser(request, memberUser, `${memberUser}-pass`);
    const reader = await apiLogin(
      request,
      hs,
      readerUser,
      `${readerUser}-pass`,
    );
    const member = await apiLogin(
      request,
      hs,
      memberUser,
      `${memberUser}-pass`,
    );
    await request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(member.userId)}/displayname`,
      { headers: member.headers, data: { displayname: memberName } },
    );
    const roomId = await createRoom(request, hs, reader, roomName, {
      invite: [member.userId],
    });
    await request.post(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/join`,
      { headers: member.headers },
    );

    await login(page, {
      available: true,
      hs,
      user: readerUser,
      pass: `${readerUser}-pass`,
    });
    await openRoom(page, roomName);
    // Off by default: the markdown textarea is the composer.
    await expect(page.getByTestId('composer-input')).toBeVisible();
    await expect(page.getByTestId('composer-rich-input')).toHaveCount(0);

    await openSettingsSection(page, 'experimental');
    await page.getByRole('switch', { name: 'Rich text composer' }).click();
    await closeSettings(page);

    const editor = page.getByRole('textbox', { name: `Message #${roomName}` });
    await expect(editor).toBeVisible({ timeout: 15_000 });
    await expect(editor).toHaveAttribute('aria-multiline', 'true');
    await expect(page.getByTestId('composer-input')).toBeHidden();

    // A paste keeps the structure the editor knows and nothing else: no script, no image,
    // no link to a scheme a message may not carry.
    await editor.click();
    await editor.evaluate((el) => {
      const data = new DataTransfer();
      data.setData(
        'text/html',
        '<p>pasted <b>bold</b><script>window.pwned = 1</script>' +
          '<img src="x" onerror="window.pwned = 1"> ' +
          '<a href="javascript:window.pwned = 1">bad</a></p>',
      );
      data.setData('text/plain', 'pasted bold bad');
      el.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(editor.locator('strong')).toHaveText('bold');
    await expect(editor.locator('script, img, a')).toHaveCount(0);
    await expect(editor).toHaveText('pasted bold bad');
    expect(await page.evaluate(() => 'pwned' in window)).toBe(false);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');

    // Bold with the markdown mode's own chord, then a mention from the menu.
    await page.keyboard.type('Hello ');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('bold');
    // The Format menu says which formats are on at the caret; picking bold there ends it.
    await page.getByTestId('composer-format').click();
    await expect(page.getByTestId('format-bold')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByTestId('format-italic')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await page.getByTestId('format-bold').click();
    await expect(editor).toBeFocused();
    await page.keyboard.type(` @${memberName.slice(0, 5)}`);
    const menu = page.getByTestId('mention-autocomplete');
    await expect(menu).toBeVisible({ timeout: 15_000 });
    await expect(
      menu.getByRole('option', { name: `${memberName} (${member.userId})` }),
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await page.keyboard.type('look');
    // A second Shift+Enter starts a paragraph; `- ` starts a list there, and Shift+Enter
    // continues it.
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('- one');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('two');
    await expect(editor.locator('strong')).toHaveText('bold');
    await expect(editor.locator('ul > li')).toHaveText(['one', 'two']);

    // Undo and redo are the editor's own history.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor.locator('ul > li')).not.toHaveText(['one', 'two']);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(editor.locator('ul > li')).toHaveText(['one', 'two']);

    await page.keyboard.press('Enter');
    await expect(editor).toHaveText('');

    // What the other member receives.
    let received: ReceivedMessage | undefined;
    await expect
      .poll(
        async () => {
          const response = await request.get(
            `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=10`,
            { headers: member.headers },
          );
          const { chunk } = (await response.json()) as {
            chunk: { type: string; content: ReceivedMessage }[];
          };
          received = chunk.find(
            (event) =>
              event.type === 'm.room.message' &&
              event.content.body?.startsWith('Hello'),
          )?.content;
          return received?.formatted_body;
        },
        { timeout: 20_000 },
      )
      .toBe(
        `<p>Hello <strong>bold</strong> <a href="https://matrix.to/#/${member.userId}">@${memberName}</a> look</p>\n` +
          '<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n',
      );
    expect(received?.body).toBe(
      `Hello **bold** @${memberName} look\n\n- one\n- two`,
    );
    expect(received?.['m.mentions']?.user_ids).toEqual([member.userId]);

    // Typed text is sent as typed: an address keeps its `_`, and Shift+Enter is a line break.
    // Bold that ends in a space is still followed by a whole address.
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('see ');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('https://en.wikipedia.org/wiki/Foo_(bar) now');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('__init__ is 2 * 3, see docs');
    // A link from the Format menu: the question keeps focus, then the editor has it back.
    await page.keyboard.press('Shift+ControlOrMeta+ArrowLeft');
    await page.getByTestId('composer-format').click();
    await page.getByTestId('format-link').click();
    const address = page.locator('trn-alert-dialog input');
    await expect(address).toBeFocused();
    await address.fill('example.org/a b');
    await page.getByTestId('alert-confirm').click();
    await expect(editor.locator('a')).toHaveText('docs');
    await expect(editor).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(editor).toHaveText('');

    let typed: ReceivedMessage | undefined;
    await expect
      .poll(
        async () => {
          const response = await request.get(
            `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=10`,
            { headers: member.headers },
          );
          const { chunk } = (await response.json()) as {
            chunk: { type: string; content: ReceivedMessage }[];
          };
          typed = chunk.find(
            (event) =>
              event.type === 'm.room.message' &&
              event.content.body?.startsWith('**see'),
          )?.content;
          return typed?.body;
        },
        { timeout: 20_000 },
      )
      .toBe(
        '**see** https://en.wikipedia.org/wiki/Foo_(bar) now\n' +
          '\\_\\_init__ is 2 * 3, see [docs](https://example.org/a%20b)',
      );
    expect(typed?.formatted_body).toBe(
      '<p><strong>see</strong> <a href="https://en.wikipedia.org/wiki/Foo_(bar)">https://en.wikipedia.org/wiki/Foo_(bar)</a> now<br>' +
        '__init__ is 2 * 3, see <a href="https://example.org/a%20b">docs</a></p>\n',
    );

    // A phone capitalises the first letter: the address is still sent whole, and the stars
    // typed beside it stay stars.
    await page.keyboard.type('Https://x.org/a_b is *the* one');
    await page.keyboard.press('Enter');
    await expect(editor).toHaveText('');

    let capitalised: ReceivedMessage | undefined;
    await expect
      .poll(
        async () => {
          const response = await request.get(
            `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=10`,
            { headers: member.headers },
          );
          const { chunk } = (await response.json()) as {
            chunk: { type: string; content: ReceivedMessage }[];
          };
          capitalised = chunk.find(
            (event) =>
              event.type === 'm.room.message' &&
              event.content.body?.startsWith('Https'),
          )?.content;
          return capitalised?.body;
        },
        { timeout: 20_000 },
      )
      .toBe('Https://x.org/a_b is \\*the* one');
    expect(capitalised?.formatted_body).toBe(
      '<p><a href="Https://x.org/a_b">Https://x.org/a_b</a> is *the* one</p>\n',
    );
  });
});
