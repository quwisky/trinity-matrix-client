import { expect, test, testResourceId } from '../../../fixtures.mts';
import { apiLogin, registerUser } from '../../../support/account.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  channel,
  expectRooms,
  registerWithRooms,
  roomApi,
  session,
  signIn,
  skipUnlessAdvertised,
} from '../../support/sliding-sync-journey.mts';

// What a room that is not open still has to deliver on "Faster sync (sliding sync)": only the
// state a request names arrives, so its call members and image packs must arrive without it being opened.
test.describe('Sliding sync, rooms that are not open', () => {
  test.skip(!session.available, 'needs a Matrix homeserver');

  const hs = session.hs as string;

  test('shows a call by someone who left the room and joined it again', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, me, rooms } = await registerWithRooms(
      request,
      'rejoin',
      2,
    );
    const [callRoom, otherRoom] = rooms;
    const caller = `sliding-caller-${testResourceId('run')}`;
    await registerUser(request, caller, `${caller}-pass`);
    const peer = await apiLogin(request, hs, caller, `${caller}-pass`);
    const api = roomApi(callRoom.roomId);
    const join = async () => {
      await sendWithRetry('invite caller', () =>
        request.post(`${api}/invite`, {
          headers: me.headers,
          data: { user_id: peer.userId },
        }),
      );
      await sendWithRetry('caller joins', () =>
        request.post(`${api}/join`, { headers: peer.headers, data: {} }),
      );
    };
    // The power level that lets every member join a call.
    await sendWithRetry('allow calls', async () => {
      const url = `${api}/state/m.room.power_levels/`;
      const levels = (await (
        await request.get(url, { headers: me.headers })
      ).json()) as { events?: Record<string, number> };
      return request.put(url, {
        headers: me.headers,
        data: {
          ...levels,
          events: { ...levels.events, 'org.matrix.msc3401.call.member': 0 },
        },
      });
    });
    await join();
    await signIn(page, user, pass);
    await expectRooms(page, [callRoom.name, otherRoom.name], 30_000);

    // The open room holds the caller as having left.
    await channel(page, callRoom.name).click();
    await sendWithRetry('caller leaves', () =>
      request.post(`${api}/leave`, { headers: peer.headers, data: {} }),
    );
    // Shown once the leave, which came before it, has arrived.
    const text = `After the leave ${testResourceId('message')}`;
    await sendWithRetry('send message', () =>
      request.put(`${api}/send/m.room.message/${testResourceId('txn')}`, {
        headers: me.headers,
        data: { msgtype: 'm.text', body: text },
      }),
    );
    await expect(
      page.locator('.scroll .msg[data-mid^="$"]', { hasText: text }),
    ).toBeVisible({ timeout: 30_000 });
    await channel(page, otherRoom.name).click();

    await join();
    await sendWithRetry('caller starts a call', () =>
      request.put(
        `${api}/state/org.matrix.msc3401.call.member/${encodeURIComponent(`_${peer.userId}_DEVICE_m.call`)}`,
        {
          headers: peer.headers,
          data: {
            application: 'm.call',
            call_id: '',
            scope: 'm.room',
            device_id: 'DEVICE',
            expires: 3_600_000,
            focus_active: {
              type: 'livekit',
              focus_selection: 'oldest_membership',
            },
            foci_preferred: [],
          },
        },
      ),
    );

    await expect(
      page
        .locator('.channel-row', { hasText: callRoom.name })
        .getByTestId('room-call'),
    ).toBeVisible({ timeout: 30_000 });
  });

  test('offers stickers added from a room that was never opened', async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    await skipUnlessAdvertised(request);
    const { user, pass, me, rooms } = await registerWithRooms(
      request,
      'packs',
      2,
    );
    const [packRoom, chatRoom] = rooms;
    await sendWithRetry('publish pack', () =>
      request.put(`${roomApi(packRoom.roomId)}/state/m.room.image_pack/fun`, {
        headers: me.headers,
        data: {
          pack: { display_name: 'Fun pack', usage: ['sticker'] },
          images: { party: { url: 'mxc://localhost/party' } },
        },
      }),
    );
    const setAddedPacks = (added: object) =>
      sendWithRetry('set added packs', () =>
        request.put(
          `${hs}/_matrix/client/v3/user/${encodeURIComponent(me.userId)}/account_data/m.image_pack.rooms`,
          { headers: me.headers, data: { rooms: added } },
        ),
      );
    await setAddedPacks({ [packRoom.roomId]: { fun: {} } });

    await signIn(page, user, pass);
    await expectRooms(page, [packRoom.name, chatRoom.name], 30_000);
    await channel(page, chatRoom.name).click();
    await page.getByTestId('composer-expressions').click();
    const stickers = page.getByTestId('expression-tab-sticker');
    await expect(stickers).toBeVisible({ timeout: 30_000 });
    await stickers.click();
    const funPack = page.getByRole('group', { name: 'Fun pack' });
    await expect(funPack.getByRole('button', { name: 'party' })).toBeVisible();

    // Another device removes the pack while this one runs.
    await setAddedPacks({});
    await expect(funPack).toHaveCount(0, {
      timeout: 30_000,
    });
  });
});
