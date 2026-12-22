import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// Covers the user card opened from a message's sender: the name and the avatar both open it
// beside the click, and its three actions reach the composer, the member info dialog and
// (by their absence on your own message) nothing at all. Real browser because the claims are
// about an anchored overlay, focus landing in the composer, and a chain of outputs from the
// row to the page. Needs a Synapse homeserver (Docker); self-skips otherwise.
const session = homeserverSession();

test.describe('Sender user card', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('a sender click opens their card, which mentions them and opens their profile', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}uc`;
    const viewerUser = `uc-viewer-${runId}`;
    const senderUser = `uc-sender-${runId}`;
    const pass = `${runId}-pass`;
    const roomName = `User card ${runId}`;
    const senderName = `Sender ${runId}`;

    await registerUser(request, viewerUser, pass);
    await registerUser(request, senderUser, pass);
    const viewer = await apiLogin(request, hs, viewerUser, pass);
    const sender = await apiLogin(request, hs, senderUser, pass);
    await request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(sender.userId)}/displayname`,
      { headers: sender.headers, data: { displayname: senderName } },
    );
    const roomId = await createRoom(request, hs, viewer, roomName, {
      invite: [sender.userId],
    });
    const room = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
    await request.post(`${room}/join`, { headers: sender.headers });
    await request.put(`${room}/send/m.room.message/${runId}-theirs`, {
      headers: sender.headers,
      data: { msgtype: 'm.text', body: 'hello from the sender' },
    });
    await request.put(`${room}/send/m.room.message/${runId}-mine`, {
      headers: viewer.headers,
      data: { msgtype: 'm.text', body: 'hello from the viewer' },
    });

    await login(page, {
      available: true,
      hs,
      user: viewerUser,
      pass,
    } as HomeserverSession);
    await openRoom(page, roomName);

    const theirs = page.locator('.msg', { hasText: 'hello from the sender' });
    const card = page.getByTestId('user-card');

    // The name opens the card with who they are in this room.
    await theirs.getByRole('button', { name: senderName }).click();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('user-card-name')).toContainText(senderName);
    await expect(card).toContainText(sender.userId);

    // Mention writes them into the composer and leaves the caret there.
    await card.getByTestId('user-card-mention').click();
    await expect(card).toBeHidden();
    const composer = page.getByTestId('composer-input');
    await expect(composer).toHaveValue(`@${senderName} `);
    await expect(composer).toBeFocused();

    // The avatar is the same door; the full profile is the member info dialog.
    await theirs.locator('button.msg__avatar').click();
    await card.getByTestId('user-card-profile').click();
    await expect(page.getByTestId('member-info')).toContainText(senderName);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('member-info')).toBeHidden();

    // Your own card offers neither messaging nor mentioning yourself.
    await page
      .locator('.msg', { hasText: 'hello from the viewer' })
      .locator('button.msg__author')
      .click();
    await expect(card).toBeVisible();
    await expect(card.getByTestId('user-card-message')).toHaveCount(0);
    await expect(card.getByTestId('user-card-mention')).toHaveCount(0);
  });
});
