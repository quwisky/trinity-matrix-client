import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
} from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import {
  closeSettings,
  openSettingsSection,
} from '../../../support/journeys/navigation.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { openMemberCard } from '../../support/member-card.mts';
import {
  signIn as signInWithSlidingSync,
  skipUnlessAdvertised,
} from '../../support/sliding-sync-journey.mts';

// Covers watching a policy list ("ban list"): Settings › Privacy › Ban lists joins the
// list's room after asking and stores it in org.matrix.mjolnir.watched_lists; a member the
// list names is marked in the member list and on their card (PolicyListsService over the
// room's m.policy.rule.* state); the mark offers the room's own ban with the reason filled
// in and bans nobody until that is confirmed; and a removed rule takes the mark away.
const session = homeserverSession();

/** Three accounts, a chat the viewer runs with the listed member in it, and a curator's list naming that member. */
async function seedBanList(request: APIRequestContext, suffix: string) {
  const hs = session.hs as string;
  const runId = `${testResourceId('run')}${suffix}`;
  const viewer = `banlist-viewer-${runId}`;
  const listed = `banlist-listed-${runId}`;
  const curator = `banlist-curator-${runId}`;
  const pass = (user: string) => `${user}-pass`;
  const roomName = `Ban list chat ${runId}`;
  const listName = `Community bans ${runId}`;
  const listedName = `Listed ${runId}`;
  const reason = `spam ${runId}`;

  for (const user of [viewer, listed, curator]) {
    await registerUser(request, user, pass(user));
  }
  const viewerApi = await passwordLogin(request, hs, viewer, pass(viewer));
  const listedApi = await passwordLogin(request, hs, listed, pass(listed));
  const curatorApi = await passwordLogin(request, hs, curator, pass(curator));
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const room = (roomId: string) =>
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;

  await request.put(
    `${hs}/_matrix/client/v3/profile/${encodeURIComponent(listedApi.userId)}/displayname`,
    {
      headers: auth(listedApi.accessToken),
      data: { displayname: listedName },
    },
  );
  const chat = await request
    .post(`${hs}/_matrix/client/v3/createRoom`, {
      headers: auth(viewerApi.accessToken),
      data: {
        name: roomName,
        preset: 'private_chat',
        invite: [listedApi.userId],
      },
    })
    .then((r) => r.json());
  await request.post(`${room(chat.room_id)}/join`, {
    headers: auth(listedApi.accessToken),
  });

  // The list is someone else's public policy room; the viewer is not in it yet.
  const list = await request
    .post(`${hs}/_matrix/client/v3/createRoom`, {
      headers: auth(curatorApi.accessToken),
      data: { name: listName, preset: 'public_chat' },
    })
    .then((r) => r.json());
  const rule = `${room(list.room_id)}/state/m.policy.rule.user/${encodeURIComponent(`rule:${listedApi.userId}`)}`;
  const ruleSet = await request.put(rule, {
    headers: auth(curatorApi.accessToken),
    data: { entity: listedApi.userId, recommendation: 'm.ban', reason },
  });
  expect(ruleSet.ok()).toBe(true);

  return {
    hs,
    auth,
    room,
    rule,
    viewer,
    viewerPass: pass(viewer),
    viewerApi,
    listedApi,
    curatorApi,
    chat,
    list,
    roomName,
    listName,
    listedName,
    reason,
  };
}

test.describe('Ban lists', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('a watched list marks the member it names and offers the ban', async ({
    page,
    request,
  }) => {
    const {
      hs,
      auth,
      room,
      rule,
      viewer,
      viewerPass,
      viewerApi,
      listedApi,
      curatorApi,
      chat,
      list,
      roomName,
      listName,
      listedName,
      reason,
    } = await seedBanList(request, 'bl');

    await login(page, {
      available: true,
      hs,
      user: viewer,
      pass: viewerPass,
    } as HomeserverSession);

    await openSettingsSection(page, 'privacy');
    const banLists = page.getByTestId('privacy-ban-lists');
    await expect(banLists.getByTestId('ban-lists-empty')).toBeVisible();
    await banLists.getByTestId('ban-lists-input').fill(list.room_id);
    await banLists.getByTestId('ban-lists-add').click();
    // Joining shows the viewer to the list's room, so it is asked for first.
    await expect(page.getByText("Join this list's room?")).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId('alert-confirm').click();

    const row = banLists.getByTestId('ban-list-row');
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText(listName, { timeout: 30_000 });
    await expect(row).toContainText('1 rule', { timeout: 30_000 });
    await closeSettings(page);

    await openRoom(page, roomName);
    await page.getByTestId('toggle-members').click();
    const memberRow = page.locator('[data-testid="member-row"]', {
      hasText: listedName,
    });
    await expect(memberRow.getByTestId('member-ban-list-mark')).toBeVisible({
      timeout: 30_000,
    });
    await expect(memberRow).toHaveAttribute(
      'aria-label',
      `View ${listedName}, on a ban list you watch`,
    );

    // Sighted users get the shield explained where the row's user ID tooltip is.
    await memberRow.hover();
    await expect(
      page.getByText(`${listedApi.userId} · On a ban list you watch`),
    ).toBeVisible();

    await openMemberCard(page, listedName);
    const marker = page.getByTestId('ban-list-marker');
    await expect(marker.getByTestId('ban-list-marker-text')).toHaveText(
      `On ban list: ${listName} — ${reason}`,
    );

    // The mark opens the room's usual ban confirmation with the list's reason filled in.
    await marker.getByTestId('ban-list-marker-ban').click();
    await expect(page.getByRole('textbox', { name: /reason/i })).toHaveValue(
      reason,
    );
    await page.getByTestId('alert-cancel').click();

    // Watching banned nobody: the member is still joined.
    const membership = await request
      .get(
        `${room(chat.room_id)}/state/m.room.member/${encodeURIComponent(listedApi.userId)}`,
        { headers: auth(viewerApi.accessToken) },
      )
      .then((r) => r.json());
    expect(membership.membership).toBe('join');

    // The curator lifts the rule: the open card follows.
    await request.put(rule, {
      headers: auth(curatorApi.accessToken),
      data: {},
    });
    await expect(marker).toBeHidden({ timeout: 30_000 });
  });

  // On sliding sync a room's state arrives only as far as the room list asks for it, so the
  // rule types are part of that request: a watched list's rules must be there without its
  // room ever being opened, and again after a reload resumes the saved connection.
  test('on sliding sync, a watched list that was never opened still marks its member', async ({
    page,
    request,
  }) => {
    await skipUnlessAdvertised(request);
    const {
      hs,
      auth,
      room,
      viewer,
      viewerPass,
      viewerApi,
      list,
      roomName,
      listedName,
    } = await seedBanList(request, 'bs');
    await request.post(`${room(list.room_id)}/join`, {
      headers: auth(viewerApi.accessToken),
    });
    const watched = await request.put(
      `${hs}/_matrix/client/v3/user/${encodeURIComponent(viewerApi.userId)}/account_data/org.matrix.mjolnir.watched_lists`,
      {
        headers: auth(viewerApi.accessToken),
        data: { references: [`https://matrix.to/#/${list.room_id}`] },
      },
    );
    expect(watched.ok()).toBe(true);

    await signInWithSlidingSync(page, viewer, viewerPass);
    const mark = page
      .locator('[data-testid="member-row"]', { hasText: listedName })
      .getByTestId('member-ban-list-mark');
    const showMembers = async () => {
      await openRoom(page, roomName);
      if (!(await page.locator('.chat-members').isVisible())) {
        await page.getByTestId('toggle-members').click();
      }
    };

    await showMembers();
    await expect(mark).toBeVisible({ timeout: 30_000 });

    await page.reload();
    await showMembers();
    await expect(mark).toBeVisible({ timeout: 30_000 });
  });
});
