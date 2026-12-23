import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { createRoom } from '../../support/space-journey.mts';

// Covers the profile time zone end to end against a real homeserver: another person's zone
// becomes a local time on their user card, and the Profile setting publishes this device's
// zone only on Save and removes it again. Real homeserver because the claims are about the
// profile-field endpoints and how support for them is detected. Self-skips without one.
const session = homeserverSession();

test.describe('Profile time zone', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');
  test.use({ timezoneId: 'Europe/Budapest' });

  test("shows another person's local time and shares your own zone only on Save", async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}tz`;
    const viewerUser = `tz-viewer-${runId}`;
    const senderUser = `tz-sender-${runId}`;
    const pass = `${runId}-pass`;
    const roomName = `Time zone ${runId}`;

    await registerUser(request, viewerUser, pass);
    await registerUser(request, senderUser, pass);
    const viewer = await apiLogin(request, hs, viewerUser, pass);
    const sender = await apiLogin(request, hs, senderUser, pass);
    const profileOf = (userId: string) =>
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(userId)}`;
    const shared = await request.put(`${profileOf(sender.userId)}/m.tz`, {
      headers: sender.headers,
      data: { 'm.tz': 'Asia/Tokyo' },
    });
    expect(shared.ok()).toBe(true);
    const roomId = await createRoom(request, hs, viewer, roomName, {
      invite: [sender.userId],
    });
    const room = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
    await request.post(`${room}/join`, { headers: sender.headers });
    await request.put(`${room}/send/m.room.message/${runId}-theirs`, {
      headers: sender.headers,
      data: { msgtype: 'm.text', body: 'hello from Tokyo' },
    });

    await login(page, {
      available: true,
      hs,
      user: viewerUser,
      pass,
    } as HomeserverSession);
    await openRoom(page, roomName);

    await page
      .locator('.msg', { hasText: 'hello from Tokyo' })
      .locator('button.msg__author')
      .click();
    await expect(page.getByTestId('user-card-local-time')).toContainText(
      /\d{1,2}:\d{2}.*GMT\+9/,
    );
    await page.keyboard.press('Escape');

    const UNSTABLE_FIELD = 'us.cloke.msc4175.tz';
    /** Both field names, so a value left under either one is seen. */
    const ownTimeZones = async () => {
      const response = await request.get(profileOf(viewer.userId), {
        headers: viewer.headers,
      });
      const profile = (await response.json()) as Record<string, unknown>;
      return [profile['m.tz'] ?? null, profile[UNSTABLE_FIELD] ?? null];
    };

    await openSettingsSection(page, 'profile');
    await expect(page.getByTestId('profile-time-zone')).toBeVisible();
    await expect(page.getByTestId('time-zone-none')).toHaveAttribute(
      'data-state',
      'selected',
    );

    // Choosing alone publishes nothing: the choice has settled (Save is offered) and the
    // profile stays empty for as long as a write would need to land.
    await page.getByTestId('time-zone-device').click();
    await expect(page.getByTestId('time-zone-save')).toBeEnabled();
    for (let check = 0; check < 5; check += 1) {
      expect(await ownTimeZones()).toEqual([null, null]);
      await page.waitForTimeout(300);
    }

    await page.getByTestId('time-zone-save').click();
    await expect.poll(ownTimeZones).toEqual(['Europe/Budapest', null]);

    // A value another client left under the unstable name goes too.
    const stale = await request.put(
      `${profileOf(viewer.userId)}/${UNSTABLE_FIELD}`,
      { headers: viewer.headers, data: { [UNSTABLE_FIELD]: 'Asia/Tokyo' } },
    );
    expect(stale.ok()).toBe(true);
    await page.getByTestId('time-zone-none').click();
    await page.getByTestId('time-zone-save').click();
    await expect.poll(ownTimeZones).toEqual([null, null]);
  });
});
