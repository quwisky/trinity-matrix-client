import { devices, expect, test, testResourceId } from '../../../fixtures.mts';
import { login, type HomeserverSession } from '../../../support/app.mts';
import { apiLogin, registerUser } from '../../../support/account.mts';
import {
  attachDarkScreenshot,
  configureRoomSettingsSuite,
  openRoom,
  session,
} from '../../support/room-settings-journey.mts';
import { createRoom } from '../../support/space-journey.mts';

// The Android user agent selects Trinity's mobile settings interaction model.
test.use({ ...devices['Pixel 5'] });

test.describe('Room settings · your profile in this room on a phone', () => {
  configureRoomSettingsSuite();

  test('saves a name for one room and offers the account profile back', async ({
    page,
    request,
    touchPlatform,
  }) => {
    test.setTimeout(150_000);
    const hs = session.hs as string;
    const user = `own-profile-phone-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    const roomName = `Own profile ${user}`;
    await registerUser(request, user, pass);
    const account = await apiLogin(request, hs, user, pass);
    await createRoom(request, hs, account, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    await page.setViewportSize({ width: 390, height: 844 });
    const composer = page.getByTestId('composer-input');
    await composer.fill('/myroom');
    await expect(page.getByTestId('slash-autocomplete')).toContainText(
      '/myroomnick',
    );
    await attachDarkScreenshot(page, 'own-profile-phone-0-slash-menu');
    await composer.fill('');
    await touchPlatform.tap(page, page.getByTestId('room-actions-overflow'));
    await touchPlatform.tap(
      page,
      page.getByTestId('overflow-open-room-settings'),
    );
    await touchPlatform.tap(
      page,
      page.getByTestId('room-settings-tab-for-you'),
    );
    await page.setViewportSize({ width: 390, height: 844 });

    const name = page.getByTestId('room-own-profile-name');
    const save = page.getByTestId('room-own-profile-save-name');
    const reset = page.getByTestId('room-own-profile-reset');
    await expect(name).toBeVisible({ timeout: 15_000 });
    await expect(reset).toBeHidden();
    await attachDarkScreenshot(page, 'own-profile-phone-1-account-profile');

    await name.fill('Countess');
    // The Save button stays beside the field instead of leaving the 390px column.
    const column = await page.getByTestId('room-own-profile').boundingBox();
    const button = await save.boundingBox();
    expect(button && column && button.x + button.width).toBeLessThanOrEqual(
      (column?.x ?? 0) + (column?.width ?? 0),
    );
    await touchPlatform.tap(page, save);
    await expect(reset).toBeVisible({ timeout: 30_000 });
    await attachDarkScreenshot(page, 'own-profile-phone-2-custom-name');

    await touchPlatform.tap(page, reset);
    await expect(reset).toBeHidden({ timeout: 30_000 });
    await attachDarkScreenshot(page, 'own-profile-phone-3-after-reset');
  });
});
