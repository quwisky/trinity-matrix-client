import { expect, test, testResourceId } from '../../../fixtures.mts';
import {
  login,
  openSettingsTab,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import {
  configureRoomSettingsSuite,
  openRoom,
  session,
  tokenFor,
} from '../../support/room-settings-journey.mts';
import { createRoom } from '../../support/space-journey.mts';

test.describe('Room settings', () => {
  configureRoomSettingsSuite();

  test('an admin blocks a server but cannot block their own', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}acl`;
    const user = `server-acl-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Servers ${runId}`;

    await registerUser(request, user, pass);
    const token = await tokenFor(request, hs, user, pass);
    const roomId = await createRoom(
      request,
      hs,
      { accessToken: token },
      roomName,
    );
    const serverAcl = async (): Promise<unknown> => {
      const res = await request.get(
        `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.server_acl/`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      return res.ok() ? await res.json() : undefined;
    };

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    await page.getByTestId('room-actions-overflow').click();
    await page.getByTestId('overflow-open-room-settings').click();
    await openSettingsTab(page, 'room-settings', 'access');

    await expect(page.getByTestId('room-server-acl-deny-empty')).toBeVisible();
    const serverToBlock = page.getByLabel('Server to block');
    const save = page.getByTestId('room-settings-save');

    // The test homeserver is `localhost`: denying it would shut this account out for good.
    await serverToBlock.fill('localhost');
    await serverToBlock.press('Enter');
    await expect(page.getByTestId('room-server-acl-refusal')).toContainText(
      'This would block your own server',
    );
    await expect(save).toBeDisabled();
    expect(await serverAcl()).toBeUndefined();
    await page.getByRole('button', { name: 'Remove localhost' }).click();

    await serverToBlock.fill('evil.example');
    await serverToBlock.press('Enter');
    await expect(page.getByTestId('room-server-acl-deny-entry')).toHaveText([
      /evil\.example/,
    ]);
    await save.click();

    await expect.poll(serverAcl, { timeout: 20_000 }).toEqual({
      allow: ['*'],
      deny: ['evil.example'],
      allow_ip_literals: true,
    });
  });
});
