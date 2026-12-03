import { test, expect, type Page } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  waitForRooms,
  webNavigate,
} from '../../../support/app.mts';
import { apiLogin, type ApiUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import {
  createEncryptedRoom,
  freshAccount,
  openRoom,
  setUpEncryption,
} from '../../support/encryption-journey.mts';

// MSC3814: once recovery is set up, the app keeps a dehydrated device, so a message sent
// while the account has no device signed in is readable after a recovery-key sign-in.
// Mirrors Element Web's "Can read messages sent while logged out". Needs Synapse with
// msc3814_enabled (the e2e stack sets it); self-skips without a homeserver.
const session = homeserverSession();
const DEHYDRATED =
  '/_matrix/client/unstable/org.matrix.msc3814.v1/dehydrated_device';

/** Sign the only account out through the account menu; the shell returns to /login. */
async function signOut(page: Page): Promise<void> {
  await page.getByTestId('user-menu-trigger').click();
  await page.getByTestId('logout').click();
  await page.getByTestId('alert-confirm').click();
  const removeAnyway = page.getByRole('button', { name: 'Remove anyway' });
  await Promise.race([
    removeAnyway.click({ timeout: 10_000 }).catch(() => undefined),
    page.waitForURL('**/login', { timeout: 10_000 }).catch(() => undefined),
  ]);
  await page.waitForURL('**/login', { timeout: 30_000 });
}

test.describe('Dehydrated device', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('a message sent while signed out everywhere is readable after a recovery-key sign-in', async ({
    page,
    secondaryApp,
    request,
  }) => {
    test.slow();
    const hs = session.hs as string;
    const alice = await freshAccount(request, hs, 'dh-a');
    const bob = await freshAccount(request, hs, 'dh-b');
    // Keyless API devices: senders never encrypt to them, so they don't count as signed in.
    const aliceApi: ApiUser = await apiLogin(
      request,
      hs,
      alice.user,
      alice.pass,
    );
    const bobApi: ApiUser = await apiLogin(request, hs, bob.user, bob.pass);

    await login(page, alice.asSession, webNavigate, 'forbid');
    const recoveryKey = await setUpEncryption(page, alice.pass);

    await expect
      .poll(
        async () => {
          const res = await request.get(`${hs}${DEHYDRATED}`, {
            headers: aliceApi.headers,
          });
          return res.ok()
            ? ((await res.json()) as { device_id?: string }).device_id
            : null;
        },
        { timeout: 30_000 },
      )
      .toBeTruthy();

    await openSettingsSection(page, 'devices');
    await expect(page.getByTestId('device-row').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByTestId('device-row').filter({ hasText: 'Dehydrated device' }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');

    const roomName = `dehydrated ${alice.user}`;
    const roomId = await createEncryptedRoom(request, hs, aliceApi, roomName);
    const invite = await request.post(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`,
      { headers: aliceApi.headers, data: { user_id: bobApi.userId } },
    );
    expect(invite.ok()).toBe(true);
    const join = await request.post(
      `${hs}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`,
      { headers: bobApi.headers, data: {} },
    );
    expect(join.ok()).toBe(true);

    const bobPage = await secondaryApp.launch();
    await login(bobPage, bob.asSession, webNavigate);
    await openRoom(bobPage, roomName);

    await signOut(page);

    const body = `sent while away ${alice.user}`;
    const composer = bobPage.getByTestId('composer-input');
    await composer.fill(body);
    await composer.press('Enter');
    await expect(composer).toHaveValue('', { timeout: 20_000 });

    await login(page, alice.asSession, webNavigate, 'expect');
    await page.getByTestId('device-confirmation-recovery-key').click();
    await page.getByTestId('recovery-key-input').fill(recoveryKey);
    await page.getByTestId('unlock-submit').click();
    await waitForRooms(page, 60_000);
    await openRoom(page, roomName);
    await expect(
      page.getByRole('article').filter({ hasText: body }),
    ).toBeVisible({ timeout: 60_000 });
  });
});
