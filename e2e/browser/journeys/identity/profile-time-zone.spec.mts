import type { Page } from '@playwright/test';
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
    const timeZoneRow = page.getByTestId('profile-time-zone');
    await expect(timeZoneRow).toContainText('Not shared');
    await timeZoneRow.click();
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
    await expect(page.getByTestId('time-zone-save')).toHaveCount(0);
    await expect(timeZoneRow).toContainText('Europe/Budapest');

    // A value another client left under the unstable name goes too.
    const stale = await request.put(
      `${profileOf(viewer.userId)}/${UNSTABLE_FIELD}`,
      { headers: viewer.headers, data: { [UNSTABLE_FIELD]: 'Asia/Tokyo' } },
    );
    expect(stale.ok()).toBe(true);
    await timeZoneRow.click();
    await page.getByTestId('time-zone-none').click();
    await page.getByTestId('time-zone-save').click();
    await expect.poll(ownTimeZones).toEqual([null, null]);
    await expect(timeZoneRow).toContainText('Not shared');
  });

  test('shows the shared zone without controls when the server forbids changing it', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}tzro`;
    const user = `tz-locked-${runId}`;
    const pass = `${runId}-pass`;

    await registerUser(request, user, pass);
    const account = await apiLogin(request, hs, user, pass);
    const shared = await request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(account.userId)}/m.tz`,
      { headers: account.headers, data: { 'm.tz': 'Asia/Tokyo' } },
    );
    expect(shared.ok()).toBe(true);
    await limitProfileFields(page, { enabled: true, disallowed: ['m.tz'] });

    await login(page, {
      available: true,
      hs,
      user,
      pass,
    } as HomeserverSession);
    await openSettingsSection(page, 'profile');
    await page.getByTestId('profile-time-zone').click();

    await expect(page.getByTestId('time-zone-shared')).toHaveText('Asia/Tokyo');
    await expect(page.getByTestId('time-zone-read-only')).toBeVisible();
    await expect(page.getByTestId('time-zone-save')).toHaveCount(0);
    await expect(page.getByTestId('time-zone-none')).toHaveCount(0);
  });

  test('says a zone is still public when the server keeps one under a name it forbids', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}tzkeep`;
    const user = `tz-kept-${runId}`;
    const pass = `${runId}-pass`;
    const UNSTABLE_FIELD = 'us.cloke.msc4175.tz';

    await registerUser(request, user, pass);
    const account = await apiLogin(request, hs, user, pass);
    const profile = `${hs}/_matrix/client/v3/profile/${encodeURIComponent(account.userId)}`;
    const shared = await request.put(`${profile}/${UNSTABLE_FIELD}`, {
      headers: account.headers,
      data: { [UNSTABLE_FIELD]: 'Asia/Tokyo' },
    });
    expect(shared.ok()).toBe(true);
    await limitProfileFields(page, { enabled: true, allowed: ['m.tz'] });

    await login(page, {
      available: true,
      hs,
      user,
      pass,
    } as HomeserverSession);
    await openSettingsSection(page, 'profile');
    await page.getByTestId('profile-time-zone').click();
    await page.getByTestId('time-zone-none').click();
    await page.getByTestId('time-zone-save').click();

    await expect(page.getByTestId('time-zone-error')).toHaveText(
      'Your profile still shows a time zone your server doesn’t let you change.',
    );
    await expect(page.getByTestId('time-zone-select')).toContainText(
      'Asia/Tokyo',
    );
    await expect(page.getByTestId('time-zone-specific')).toHaveAttribute(
      'data-state',
      'selected',
    );
    const after = await request.get(profile, { headers: account.headers });
    expect(await after.json()).toMatchObject({
      [UNSTABLE_FIELD]: 'Asia/Tokyo',
    });
  });
});

/**
 * The pinned Synapse always allows profile fields, so its capabilities answer is rewritten on
 * the way to the app; the profile itself stays the homeserver's.
 */
async function limitProfileFields(
  page: Page,
  rule: Record<string, unknown>,
): Promise<void> {
  await page.route('**/_matrix/client/v3/capabilities', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      capabilities: Record<string, unknown>;
    };
    body.capabilities['m.profile_fields'] = rule;
    await route.fulfill({ response, json: body });
  });
}
