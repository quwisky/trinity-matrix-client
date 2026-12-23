import { expect, test, testResourceId } from '../../../fixtures.mts';
import { login, type HomeserverSession } from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import {
  HS_SERVER_NAME,
  configureRoomSettingsSuite,
  openRoom,
  session,
  tokenFor,
} from '../../support/room-settings-journey.mts';

// Covers Room settings › Bridges: an m.bridge state event the room really synced reaches the
// read-only panel, and emptying that event (how a bridge is removed) while the panel is open
// takes the section away and returns the reader to General.
test.describe('Room settings bridges', () => {
  configureRoomSettingsSuite();

  test('lists a synced bridge and leaves the section when it is removed', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}br`;
    const user = `bridged-${runId}`;
    const pass = `${user}-pass`;
    const bot = `ircbot-${runId}`;
    const roomName = `Bridged ${runId}`;
    const userId = `@${user}:${HS_SERVER_NAME}`;
    const botId = `@${bot}:${HS_SERVER_NAME}`;

    await registerUser(request, user, pass);
    await registerUser(request, bot, `${bot}-pass`);
    const auth = {
      Authorization: `Bearer ${await tokenFor(request, hs, user, pass)}`,
    };
    const roomId = await request
      .post(`${hs}/_matrix/client/v3/createRoom`, {
        headers: auth,
        data: { name: roomName, preset: 'public_chat' },
      })
      .then((r) => r.json())
      .then((j) => j.room_id as string);
    const join = await request.post(
      `${hs}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`,
      {
        headers: {
          Authorization: `Bearer ${await tokenFor(request, hs, bot, `${bot}-pass`)}`,
        },
        data: {},
      },
    );
    expect(join.ok()).toBe(true);
    const setBridge = async (content: Record<string, unknown>) => {
      const response = await request.put(
        `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.bridge/irc`,
        { headers: auth, data: content },
      );
      expect(response.ok()).toBe(true);
    };
    await setBridge({
      bridgebot: botId,
      creator: userId,
      protocol: { id: 'irc', displayname: 'IRC' },
      network: { id: 'libera', displayname: 'Libera Chat' },
      channel: {
        id: '#trinity',
        displayname: '#trinity',
        external_url: 'https://web.libera.chat/#trinity',
      },
    });

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    await page.getByTestId('room-actions-overflow').click();
    await page.getByTestId('overflow-open-room-settings').click();
    await expect(page.getByTestId('room-settings')).toBeVisible({
      timeout: 10_000,
    });
    await page.getByTestId('room-settings-tab-bridges').click();

    const panel = page.getByTestId('room-settings-panel-bridges');
    const bridge = panel.getByTestId('room-bridge');
    await expect(bridge).toHaveCount(1);
    await expect(
      bridge.getByRole('heading', { name: 'IRC · Libera Chat' }),
    ).toBeVisible();
    await expect(bridge.getByText('#trinity', { exact: true })).toBeVisible();
    const link = bridge.getByTestId('room-bridge-channel-link');
    await expect(link).toHaveText('web.libera.chat');
    await expect(link).toHaveAttribute(
      'href',
      'https://web.libera.chat/#trinity',
    );
    await expect(bridge.getByText(botId, { exact: true })).toBeVisible();
    // The bot joined, so the only warning is that the reader, not the bot, sent the event.
    await expect(bridge.getByTestId('room-bridge-bot-absent')).toHaveCount(0);
    await expect(
      bridge.getByTestId('room-bridge-sender-not-bot'),
    ).toBeVisible();
    await expect(bridge.getByText(userId, { exact: true })).toHaveCount(2);

    await setBridge({});

    await expect(panel).toBeHidden({ timeout: 15_000 });
    await expect(page.getByTestId('room-settings-tab-bridges')).toHaveCount(0);
    await expect(page.getByTestId('room-settings-section-heading')).toHaveText(
      'General',
    );
  });
});
