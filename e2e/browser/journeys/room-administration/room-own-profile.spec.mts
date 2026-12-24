import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
} from '../../../fixtures.mts';
import { login, type HomeserverSession } from '../../../support/app.mts';
import {
  apiLogin,
  registerUser,
  type ApiUser,
} from '../../../support/account.mts';
import { solidPng } from '../../support/png.mts';
import {
  attachDarkScreenshot,
  configureRoomSettingsSuite,
  openRoom,
  session,
} from '../../support/room-settings-journey.mts';
import { createRoom } from '../../support/space-journey.mts';

test.use({ viewport: { width: 1280, height: 800 } });

async function ownMemberEvent(
  request: APIRequestContext,
  hs: string,
  account: ApiUser,
  roomId: string,
): Promise<Record<string, unknown>> {
  const response = await request.get(
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.member/${encodeURIComponent(account.userId)}`,
    { headers: account.headers },
  );
  return (await response.json()) as Record<string, unknown>;
}

test.describe('Room settings · your profile in this room', () => {
  configureRoomSettingsSuite();

  test('sets a name and picture for one room, then puts the account profile back', async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const hs = session.hs as string;
    const user = `own-profile-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    const roomName = `Own profile ${user}`;
    const accountName = 'Ada Lovelace';
    await registerUser(request, user, pass);
    const account = await apiLogin(request, hs, user, pass);
    await request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(account.userId)}/displayname`,
      { headers: account.headers, data: { displayname: accountName } },
    );
    const roomId = await createRoom(request, hs, account, roomName);
    const memberEvent = () => ownMemberEvent(request, hs, account, roomId);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);

    const composer = page.getByTestId('composer-input');
    await composer.fill('/myroom');
    await expect(page.getByTestId('slash-autocomplete')).toContainText(
      '/myroomnick',
    );
    await attachDarkScreenshot(page, 'own-profile-desktop-0-slash-menu');
    await composer.fill('/myroomnick Duchess');
    await composer.press('Enter');
    await expect
      .poll(memberEvent, { timeout: 30_000 })
      .toMatchObject({ membership: 'join', displayname: 'Duchess' });
    await expect(composer).toHaveValue('');
    // A bare command still has its menu open: the first Enter completes it, the second runs it.
    await composer.fill('/myroomnick');
    await composer.press('Enter');
    await composer.press('Enter');
    await expect
      .poll(memberEvent, { timeout: 30_000 })
      .toMatchObject({ membership: 'join', displayname: accountName });

    // `/myroomavatar` opens Room settings on the section that holds the picture.
    await composer.fill('/myroomavatar');
    await composer.press('Enter');
    await composer.press('Enter');

    const name = page.getByTestId('room-own-profile-name');
    const reset = page.getByTestId('room-own-profile-reset');
    await expect(name).toHaveValue(accountName, { timeout: 15_000 });
    await expect(reset).toBeHidden();
    await attachDarkScreenshot(page, 'own-profile-desktop-1-account-profile');

    await name.fill('Countess');
    await page.getByTestId('room-own-profile-save-name').click();
    await expect
      .poll(memberEvent, { timeout: 30_000 })
      .toMatchObject({ membership: 'join', displayname: 'Countess' });
    await expect(reset).toBeVisible({ timeout: 15_000 });
    await attachDarkScreenshot(page, 'own-profile-desktop-2-custom-name');

    await page
      .locator('[data-testid="room-own-profile"] input[type="file"]')
      .setInputFiles({
        name: 'me.png',
        mimeType: 'image/png',
        buffer: solidPng(64, 64, [176, 96, 208]),
      });
    await expect
      .poll(async () => (await memberEvent())['avatar_url'], {
        timeout: 30_000,
      })
      .toMatch(/^mxc:\/\//);
    await expect(
      page.getByTestId('room-own-profile-picture-feedback'),
    ).toHaveText('Your picture in this room is updated.');
    expect(await memberEvent()).toMatchObject({ displayname: 'Countess' });
    await attachDarkScreenshot(page, 'own-profile-desktop-3-custom-picture');

    const profile = (await request
      .get(
        `${hs}/_matrix/client/v3/profile/${encodeURIComponent(account.userId)}`,
        { headers: account.headers },
      )
      .then((response) => response.json())) as Record<string, unknown>;
    expect(profile['displayname']).toBe(accountName);
    expect(profile['avatar_url']).toBeUndefined();

    await reset.click();
    await expect
      .poll(memberEvent, { timeout: 30_000 })
      .toEqual({ membership: 'join', displayname: accountName });
    await expect(reset).toBeHidden({ timeout: 15_000 });
    await expect(name).toHaveValue(accountName);
    await attachDarkScreenshot(page, 'own-profile-desktop-4-after-reset');
  });
});
