import {
  devices,
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import type { ApiUser } from '../../../support/account.mts';
import { homeserverSession } from '../../../support/app.mts';
import { describeFailure } from '../../../support/http-failure.mts';
import {
  expectSheetAtBottomEdge,
  openRoom,
  registerServerAdmin,
  seedPerson,
  signInWithServerAdminOn,
  type Person,
} from '../../support/server-admin.mts';
import { createRoom, membership } from '../../support/space-journey.mts';

const session = homeserverSession();

interface SharedRoom {
  readonly id: string;
  readonly name: string;
  readonly owner: Person;
  readonly member: Person;
}

/** A private room with its owner and one member, which the server admin isn't in. */
async function seedSharedRoom(request: APIRequestContext): Promise<SharedRoom> {
  const owner = await seedPerson(request, 'Tom');
  const member = await seedPerson(request, 'Anna');
  const name = `Garden ${testResourceId('run')}`;
  const id = await createRoom(request, session.hs!, owner.api, name, {
    invite: [member.api.userId],
  });
  await membership(request, session.hs!, member.api, id, 'join');
  return { id, name, owner, member };
}

/** Whether the server lets `user` name the room or refuses it; any other answer says neither. */
async function canRename(
  request: APIRequestContext,
  user: ApiUser,
  room: SharedRoom,
): Promise<boolean> {
  const response = await request.put(
    `${session.hs}/_matrix/client/v3/rooms/${encodeURIComponent(room.id)}/state/m.room.name/`,
    { headers: user.headers, data: { name: `${room.name} renamed` } },
  );
  if (response.ok()) return true;
  if (response.status() === 403) return false;
  throw new Error(await describeFailure('name a room', response));
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const adminsRow = (page: Page) => page.getByTestId('server-admin-room-admins');
const admins = (page: Page) => page.getByTestId('server-admin-room-admin');
const addAdmin = (page: Page) =>
  page.getByTestId('server-admin-room-admins-add');
const candidates = (page: Page) =>
  page.getByTestId('server-admin-room-candidate');
const confirm = (page: Page) => page.getByTestId('alert-confirm').click();
const made = (page: Page) => page.getByTestId('server-admin-room-admins-made');

async function openRoomAdmins(page: Page, room: SharedRoom): Promise<void> {
  await openRoom(page, room);
  await adminsRow(page).click();
  await expect(heading(page)).toHaveText('Room admins');
}

/** Open the question whether to make the room's only other member an admin. */
async function chooseMember(page: Page, { member }: SharedRoom): Promise<void> {
  await addAdmin(page).click();
  await expect(heading(page)).toHaveText('Choose an admin');
  await expect(candidates(page)).toHaveCount(1);
  await expect(candidates(page)).toContainText(member.api.userId);
  await candidates(page).click();
  await expect(page.getByRole('dialog')).toContainText(member.api.userId);
}

async function expectHandedOver(
  page: Page,
  { owner, member }: SharedRoom,
): Promise<void> {
  await expect(heading(page)).toHaveText('Room admins');
  await expect(made(page)).toHaveText(
    `${member.name} is now an admin of this room.`,
  );
  await expect(admins(page)).toHaveCount(2);
  for (const { api } of [owner, member]) {
    await expect(admins(page).filter({ hasText: api.userId })).toBeVisible();
  }
}

/** Collects each request to make somebody an admin that the page sends from now on. */
function recordHandovers(page: Page): readonly string[] {
  const sent: string[] = [];
  page.on('request', (outgoing) => {
    if (outgoing.url().endsWith('/make_room_admin')) sent.push(outgoing.url());
  });
  return sent;
}

test.describe('Room admins', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('makes a member an admin of a private room the server admin is not in', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'hand-over');
    const room = await seedSharedRoom(request);
    await signInWithServerAdminOn(page, admin);
    await openRoomAdmins(page, room);
    await expect(admins(page)).toHaveCount(1);
    await expect(admins(page)).toContainText(room.owner.api.userId);
    expect(await canRename(request, room.member.api, room)).toBe(false);

    const handovers = recordHandovers(page);
    await chooseMember(page, room);
    await confirm(page);
    await expectHandedOver(page, room);
    expect(handovers).toHaveLength(1);
    expect(await canRename(request, room.member.api, room)).toBe(true);
  });

  test('says that nobody can be made an admin once the only admin has left', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'admin-left');
    const room = await seedSharedRoom(request);
    const { owner } = room;
    await membership(request, session.hs!, owner.api, room.id, 'leave');
    await signInWithServerAdminOn(page, admin);
    await openRoomAdmins(page, room);

    await expect(page.getByTestId('server-admin-handover-note')).toContainText(
      'Nobody in the room can make someone an admin',
    );
    await expect(admins(page)).toHaveCount(1);
    await expect(admins(page)).toContainText(owner.api.userId);
    await expect(admins(page)).toContainText('Not in the room');
    await expect(addAdmin(page)).toHaveCount(0);
  });

  // Tuwunel before 2.1 freezes a private room when it is asked to make somebody outside it an admin.
  test('sends nothing for a member who leaves while the question is open', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'member-left');
    const room = await seedSharedRoom(request);
    const { owner, member } = room;
    await signInWithServerAdminOn(page, admin);
    await openRoomAdmins(page, room);
    const handovers = recordHandovers(page);

    await chooseMember(page, room);
    await membership(request, session.hs!, member.api, room.id, 'leave');
    await confirm(page);
    await expect(page.getByTestId('server-admin-room-choose-error')).toHaveText(
      "They aren't in this room any more. Nothing was changed.",
    );
    expect(handovers).toEqual([]);

    const message = await request.put(
      `${session.hs}/_matrix/client/v3/rooms/${encodeURIComponent(room.id)}/send/m.room.message/still-works`,
      {
        headers: owner.api.headers,
        data: { msgtype: 'm.text', body: 'Still here' },
        timeout: 10_000,
      },
    );
    expect(message.status()).toBe(200);
  });
});

test.describe('Room admins on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('asks in a sheet, and Back leads to Room admins and then to the room', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone-admins');
    const room = await seedSharedRoom(request);
    const back = page.getByTestId('server-admin-mobile-back');
    await signInWithServerAdminOn(page, admin);
    await openRoomAdmins(page, room);

    await chooseMember(page, room);
    await expectSheetAtBottomEdge(page);
    await page.getByTestId('alert-cancel').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await back.click();
    await expect(heading(page)).toHaveText('Room admins');

    await chooseMember(page, room);
    await confirm(page);
    await expectHandedOver(page, room);
    // The system's Back must not lead to the choice that was just made.
    await page.goBack();
    await expect(heading(page)).toHaveText(room.name);
    await expect(adminsRow(page)).toBeVisible();
  });
});
