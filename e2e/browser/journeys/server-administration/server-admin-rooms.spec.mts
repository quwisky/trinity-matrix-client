import {
  devices,
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import type { ApiUser } from '../../../support/account.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { describeFailure } from '../../../support/http-failure.mts';
import { openNamedRoom } from '../../../support/message-composer.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import { freshAccount } from '../../support/encryption-journey.mts';
import {
  apiSession,
  openServerAdmin,
  registerServerAdmin,
  seedReportedMessage,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';
import { membership } from '../../support/space-journey.mts';

const session = homeserverSession();

interface PublicRoom {
  readonly id: string;
  readonly name: string;
  readonly address: string;
}

/** An unencrypted room anyone can join, whose name and address both hold this test's run ID. */
async function seedPublicRoom(
  request: APIRequestContext,
  owner: ApiUser,
  label: string,
): Promise<PublicRoom> {
  const run = testResourceId('run');
  const name = `${label} ${run}`;
  // Neither holds the other, so a search by one can't be answered by the other.
  const localpart = `${label.toLowerCase()}-door-${run}`;
  const created = await sendWithRetry('create a public room', () =>
    request.post(`${session.hs}/_matrix/client/v3/createRoom`, {
      headers: owner.headers,
      data: { name, preset: 'public_chat', room_alias_name: localpart },
    }),
  );
  const { room_id: id } = (await created.json()) as { room_id: string };
  const server = owner.userId.slice(owner.userId.indexOf(':'));
  return { id, name, address: `#${localpart}${server}` };
}

const seedUser = async (request: APIRequestContext, label: string) => {
  const account = await freshAccount(request, session.hs!, label);
  return { account, api: await apiSession(request, account) };
};

/** Whether the server lets `user` join or refuses it; any other answer says neither. */
async function canJoin(
  request: APIRequestContext,
  user: ApiUser,
  roomId: string,
): Promise<boolean> {
  const response = await request.post(
    `${session.hs}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`,
    { headers: user.headers, data: {} },
  );
  if (response.ok()) return true;
  if (response.status() === 403) return false;
  throw new Error(await describeFailure('join a room', response));
}

async function joinedRooms(
  request: APIRequestContext,
  user: ApiUser,
): Promise<readonly string[]> {
  const response = await sendWithRetry('list joined rooms', () =>
    request.get(`${session.hs}/_matrix/client/v3/joined_rooms`, {
      headers: user.headers,
    }),
  );
  return ((await response.json()) as { joined_rooms: string[] }).joined_rooms;
}

const roomRequest = (
  request: APIRequestContext,
  admin: ApiUser,
  roomId: string,
  path = '',
) =>
  request.get(
    `${session.hs}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}${path}`,
    { headers: admin.headers },
  );

/** Whether the server holds the room, asked as `admin`. */
async function isOnServer(
  request: APIRequestContext,
  admin: ApiUser,
  roomId: string,
): Promise<boolean> {
  const response = await roomRequest(request, admin, roomId);
  if (response.ok()) return true;
  if (response.status() === 404) return false;
  throw new Error(await describeFailure('read a room', response));
}

/** Whether the server holds the room as blocked, also one that is gone; asked as `admin`. */
async function isBlocked(
  request: APIRequestContext,
  admin: ApiUser,
  roomId: string,
): Promise<boolean> {
  const response = await sendWithRetry('read a room block', () =>
    roomRequest(request, admin, roomId, '/block'),
  );
  return ((await response.json()) as { block: boolean }).block;
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const search = (page: Page) => page.getByTestId('server-admin-rooms-search');
const rows = (page: Page) => page.getByTestId('server-admin-room');
const roomRow = (page: Page, { name }: PublicRoom) =>
  rows(page).filter({ hasText: name });
const blockedSwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Blocked' });
const confirm = (page: Page) => page.getByTestId('alert-confirm').click();
const deleteRow = (page: Page) => page.getByTestId('server-admin-room-delete');
const typedName = (page: Page) => page.getByTestId('server-admin-delete-typed');
const submitDeletion = (page: Page) =>
  page.getByTestId('server-admin-delete-submit');
const deletion = (page: Page) => page.getByTestId('server-admin-room-deletion');

/** The page asks how it went only every two seconds. */
const expectDeleted = (page: Page) =>
  expect(deletion(page)).toHaveText('Room deleted', { timeout: 30_000 });

/** Open a room's page from the list of rooms. */
async function openRoom(page: Page, room: PublicRoom): Promise<void> {
  await page.goto('/admin/rooms');
  await search(page).fill(room.name);
  await roomRow(page, room).click();
  await expect(heading(page)).toHaveText(room.name);
}

test.describe('Rooms', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('finds a room the admin is not in by name, address and ID, and shows who is in it', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'find-room');
    const { api: owner } = await seedUser(request, 'owner');
    const { api: member } = await seedUser(request, 'member');
    const garden = await seedPublicRoom(request, owner, 'Garden');
    const cellar = await seedPublicRoom(request, owner, 'Cellar');
    await membership(request, session.hs!, member, garden.id, 'join');
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/rooms');

    await search(page).fill(testResourceId('run'));
    await expect(roomRow(page, garden)).toContainText('2 members');
    await expect(roomRow(page, cellar)).toContainText('1 member');

    // Each search finds the other room than the one before, so no row is a leftover.
    for (const [text, found] of [
      [garden.name, garden],
      [cellar.address, cellar],
      [garden.id, garden],
    ] as const) {
      await search(page).fill(text);
      await expect(roomRow(page, found)).toBeVisible();
      await expect(rows(page)).toHaveCount(1);
    }

    await search(page).fill(`${garden.address.split(':')[0]}:other.example`);
    await expect(page.getByTestId('server-admin-rooms-status')).toHaveText(
      'No rooms found',
    );
    await expect(rows(page)).toHaveCount(0);

    await openRoom(page, garden);
    await expect(page.getByTestId('server-admin-item-id')).toHaveText(
      garden.address,
    );
    await expect(page.getByTestId('server-admin-room-summary')).toHaveText(
      `Anyone can join · Not encrypted · Created by ${owner.userId}`,
    );
    await page.getByTestId('server-admin-room-members').click();
    await expect(heading(page)).toHaveText('Members');
    const members = page.getByTestId('server-admin-room-member');
    await expect(members).toHaveCount(2);
    await expect(members.filter({ hasText: owner.userId })).toBeVisible();
    await expect(members.filter({ hasText: member.userId })).toBeVisible();
  });

  test('blocks a room, which keeps others out until it is unblocked', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'block');
    const { api: owner } = await seedUser(request, 'owner');
    const { api: outsider } = await seedUser(request, 'outsider');
    const room = await seedPublicRoom(request, owner, 'Garden');
    await signInWithServerAdminOn(page, admin);
    await openRoom(page, room);
    await expect(blockedSwitch(page)).not.toBeChecked();

    await blockedSwitch(page).click();
    await confirm(page);
    await expect(blockedSwitch(page)).toBeChecked();
    expect(await canJoin(request, outsider, room.id)).toBe(false);
    expect(await joinedRooms(request, owner)).toContain(room.id);

    // Loaded anew, so the switch is the server's answer.
    await page.reload();
    await expect(blockedSwitch(page)).toBeChecked();
    await blockedSwitch(page).click();
    await confirm(page);
    await expect(blockedSwitch(page)).not.toBeChecked();
    expect(await canJoin(request, outsider, room.id)).toBe(true);
  });

  test('deletes a room only once its name is typed, and takes out who was in it', async ({
    page,
    secondaryApp,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'delete');
    const adminApi = await apiSession(request, admin);
    const { api: owner } = await seedUser(request, 'owner');
    const { account, api: member } = await seedUser(request, 'member');
    const room = await seedPublicRoom(request, owner, 'Garden');
    const kept = await seedPublicRoom(request, owner, 'Cellar');
    for (const { id } of [room, kept]) {
      await membership(request, session.hs!, member, id, 'join');
    }

    await signInWithServerAdminOn(page, admin);
    await openRoom(page, room);
    const deletions: string[] = [];
    page.on('request', (sent) => {
      if (sent.method() === 'DELETE') deletions.push(sent.url());
    });
    await deleteRow(page).click();
    await typedName(page).fill(kept.name);
    await submitDeletion(page).click();
    await expect(
      page.getByText("That doesn't match the room's name."),
    ).toBeVisible();
    expect(deletions).toEqual([]);
    expect(await isOnServer(request, adminApi, room.id)).toBe(true);

    await typedName(page).fill(room.name);
    await submitDeletion(page).click();
    await expectDeleted(page);
    await expect(deleteRow(page)).toHaveCount(0);
    await expect(blockedSwitch(page)).toHaveCount(0);

    expect(await isOnServer(request, adminApi, room.id)).toBe(false);
    expect(await isOnServer(request, adminApi, kept.id)).toBe(true);
    expect(await joinedRooms(request, member)).toEqual([kept.id]);
    expect(await canJoin(request, member, room.id)).toBe(false);

    // Signed in only now: a server can purge a room before every open client has heard of it, and
    // such a client goes on listing the room.
    const memberPage = await secondaryApp.launch();
    await login(memberPage, account.asSession);
    await openNamedRoom(memberPage, kept.name);
    await expect(
      memberPage.locator('.channel').filter({ hasText: room.name }),
    ).toHaveCount(0);

    await page.getByRole('button', { name: 'Back to Rooms' }).click();
    await search(page).fill(testResourceId('run'));
    await expect(roomRow(page, kept)).toBeVisible();
    await expect(roomRow(page, room)).toHaveCount(0);
  });
});

test.describe('Reports about a deleted room', () => {
  test.skip(!session.available, 'needs a homeserver');
  test.skip(session.kind !== 'synapse', 'only Synapse lists reports');

  test('are no longer listed', async ({ page, request }) => {
    const admin = await registerServerAdmin(request, 'reported-room');
    const kept = await seedReportedMessage(request, 'kept');
    const report = await seedReportedMessage(request, 'gone');
    const reportRow = (reason: string) =>
      page.getByTestId('server-admin-report').filter({ hasText: reason });
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/reports');
    await reportRow(report.reason).click();

    await page.getByTestId('server-admin-report-room').click();
    await expect(heading(page)).toHaveText(
      `gone room ${testResourceId('run')}`,
    );
    await deleteRow(page).click();
    await typedName(page).fill(`gone room ${testResourceId('run')}`);
    await submitDeletion(page).click();
    await expectDeleted(page);

    await page.getByRole('button', { name: 'Reports', exact: true }).click();
    await expect(reportRow(kept.reason)).toBeVisible();
    await expect(reportRow(report.reason)).toHaveCount(0);
    // Once more with the list as the server answers it, not as the page kept it.
    await page.reload();
    await expect(reportRow(kept.reason)).toBeVisible();
    await expect(reportRow(report.reason)).toHaveCount(0);
  });
});

test.describe('Rooms on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('goes from the sections to a room, deletes it without a block, and Back retraces each step', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone-room');
    const adminApi = await apiSession(request, admin);
    const { api: owner } = await seedUser(request, 'owner');
    const room = await seedPublicRoom(request, owner, 'Garden');
    const kept = await seedPublicRoom(request, owner, 'Cellar');
    await signInWithServerAdminOn(page, admin);

    await openServerAdmin(page, adminApi.userId);
    await expect(heading(page)).toHaveText('Server admin');
    await page.getByRole('button', { name: 'Rooms', exact: true }).click();
    await expect(heading(page)).toHaveText('Rooms');
    await search(page).fill(testResourceId('run'));
    await roomRow(page, room).click();
    await expect(heading(page)).toHaveText(room.name);

    await deleteRow(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.getByTestId('server-admin-delete-block').click();
    await typedName(page).fill(room.name);
    await submitDeletion(page).click();
    await expectDeleted(page);
    expect(await isOnServer(request, adminApi, room.id)).toBe(false);
    expect(await isBlocked(request, adminApi, room.id)).toBe(false);

    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText('Rooms');
    await expect(search(page)).toHaveValue(testResourceId('run'));
    await expect(roomRow(page, kept)).toBeVisible();
    await expect(roomRow(page, room)).toHaveCount(0);
    await page.goBack();
    await expect(heading(page)).toHaveText('Server admin');
  });
});
