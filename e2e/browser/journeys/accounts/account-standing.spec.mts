import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  readPreference,
  waitForSent,
} from '../../../support/app.mts';
import {
  apiLogin,
  registerUser,
  setAccountLocked,
  setAccountSuspended,
  type AccountSession,
} from '../../../support/account.mts';
import {
  openNamedRoom,
  sendComposerLines,
} from '../../../support/message-composer.mts';
import {
  createEncryptedRoom,
  freshAccount,
} from '../../support/encryption-journey.mts';

// A homeserver admin locks, then suspends, a signed-in account. Only Synapse's admin API can
// do either, so the journeys skip on Tuwunel.
const session = homeserverSession();

/** A server admin of this attempt's own, to call the admin API with. */
async function serverAdmin(
  request: APIRequestContext,
): Promise<AccountSession> {
  const user = `standing-admin-${testResourceId('run')}`;
  await registerUser(request, user, `${user}-pass`, true);
  return apiLogin(request, session.hs as string, user, `${user}-pass`);
}

async function storedDevice(page: Page, userId: string): Promise<unknown> {
  const registry = JSON.parse(
    (await readPreference(page, 'matrix.accounts')) ?? '{}',
  ) as { accounts?: { userId: string; deviceId: string }[] };
  return registry.accounts?.find((account) => account.userId === userId)
    ?.deviceId;
}

const messageRow = (page: Page, text: string) =>
  page.locator('.scroll .msg[data-mid]', { hasText: text });

test.describe('an account its homeserver locks or suspends', () => {
  test.skip(
    !session.available || session.kind !== 'synapse',
    'Locking and suspending need Synapse’s admin API.',
  );
  // A lock shows on the next sync, which can be a whole long-poll away.
  test.describe.configure({ timeout: 180_000 });

  test('a locked account keeps its session and reads its encrypted history again once unlocked', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const account = await freshAccount(request, hs, 'locked');
    const api = await apiLogin(request, hs, account.user, account.pass);
    const admin = await serverAdmin(request);
    const roomName = `Locked ${testResourceId('room')}`;
    await createEncryptedRoom(request, hs, api, roomName);

    await login(page, account.asSession);
    await openNamedRoom(page, roomName);
    const text = `before the lock ${testResourceId('message')}`;
    await sendComposerLines(page, [text]);
    await waitForSent(messageRow(page, text));
    const device = await storedDevice(page, api.userId);
    expect(device).toBeTruthy();

    await setAccountLocked(request, admin, api.userId, true);

    const notice = page.getByTestId('account-locked');
    await expect(notice).toBeVisible({ timeout: 90_000 });
    await expect(notice).toContainText('Your account is locked');
    await expect(page.locator('.rooms-workspace')).toHaveCount(0);
    // Still signed in as the same device: not sent to sign in, nothing forgotten.
    expect(new URL(page.url()).pathname).toMatch(/^\/rooms/);
    expect(await storedDevice(page, api.userId)).toBe(device);

    // An app started while the account is locked finds it locked again, still signed in.
    await page.reload();
    await expect(notice).toBeVisible({ timeout: 90_000 });
    expect(new URL(page.url()).pathname).toMatch(/^\/rooms/);
    expect(await storedDevice(page, api.userId)).toBe(device);

    await setAccountLocked(request, admin, api.userId, false);

    await expect(notice).toBeHidden({ timeout: 60_000 });
    // A restart reads the message back from the kept crypto store.
    await page.reload();
    await openNamedRoom(page, roomName);
    await expect(messageRow(page, text)).toBeVisible({ timeout: 30_000 });
    expect(await storedDevice(page, api.userId)).toBe(device);
  });

  test('a suspended account reads but cannot send until it is unsuspended', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const account = await freshAccount(request, hs, 'suspended');
    const api = await apiLogin(request, hs, account.user, account.pass);
    const admin = await serverAdmin(request);
    const roomName = `Suspended ${testResourceId('room')}`;
    await createEncryptedRoom(request, hs, api, roomName);

    await login(page, account.asSession);
    await openNamedRoom(page, roomName);
    const before = `before the suspension ${testResourceId('message')}`;
    await sendComposerLines(page, [before]);
    await waitForSent(messageRow(page, before));

    await setAccountSuspended(request, admin, api.userId, true);
    // Nothing reports a suspension until the server refuses a request.
    await sendComposerLines(page, ['refused while suspended']);

    const unavailable = page.getByTestId('composer-post-unavailable');
    await expect(unavailable).toContainText('Your account is suspended', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('composer-input')).toHaveCount(0);
    await expect(messageRow(page, before)).toBeVisible();

    await setAccountSuspended(request, admin, api.userId, false);
    await page.getByTestId('open-system-status').click();
    await page
      .getByTestId('attention-list')
      .getByRole('button', { name: 'Try again' })
      .click();
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('composer-input')).toBeVisible();
    const after = `after the suspension ${testResourceId('message')}`;
    await sendComposerLines(page, [after]);
    await waitForSent(messageRow(page, after));
    await expect(unavailable).toHaveCount(0);
  });
});
