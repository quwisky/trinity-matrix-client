import { expect, test, testResourceId } from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { createRoom } from '../../support/space-journey.mts';

// What the installed PWA does when the system share sheet opens it: the browser navigates to
// the manifest's `share_target.action` with the shared title, text and link as query
// parameters. The share sheet itself is the operating system's and is not driven here.
const session = homeserverSession();

test.describe('Sharing text into the web app', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('asks for the room and puts the shared link in its draft', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const user = `webshare-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Shared into ${runId}`;
    await registerUser(request, user, pass);
    const account = await passwordLogin(request, hs, user, pass);
    await createRoom(request, hs, account, roomName);

    await login(page, { available: true, hs, user, pass });
    await expect(page.locator('.channel', { hasText: roomName })).toBeVisible({
      timeout: 30_000,
    });

    // Android Chrome's shape: the page title, and the link in `text`.
    const link = `https://example.org/${runId}?a=1`;
    await page.goto(
      `/share?title=${encodeURIComponent('An article')}&text=${encodeURIComponent(link)}`,
    );

    const input = page.getByTestId('switcher-input');
    await expect(input).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).searchParams.has('text')).toBe(false);
    await input.fill(roomName);
    await page
      .getByTestId('switcher-result')
      .filter({ hasText: runId })
      .click();

    const composer = page.getByTestId('composer-input');
    await expect(composer).toHaveValue(`An article\n${link}`, {
      timeout: 15_000,
    });

    // The share was handed over once: a reload does not ask again. The picker opens when the
    // rooms page is created, so a room list and an open composer come after it would have.
    await page.reload();
    await expect(page.locator('.channel', { hasText: roomName })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('composer-input')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('switcher-input')).toBeHidden();
  });
});
