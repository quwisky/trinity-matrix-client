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
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  apiSession,
  openUser,
  registerServerAdmin,
  seedPerson,
  signInWithServerAdminOn,
  type Person,
} from '../../support/server-admin.mts';
import {
  createRoom,
  membership,
  urlSegment,
} from '../../support/space-journey.mts';

const session = homeserverSession();

/** What a person and a witness put into an unencrypted room that they share. */
interface SharedRoom {
  readonly id: string;
  readonly witness: ApiUser;
  /** The person's messages, by event ID. */
  readonly messages: readonly string[];
  /** The person's uploaded file, as an `mxc://` URI. */
  readonly file: string;
  readonly witnessMessage: string;
  readonly witnessFile: string;
}

async function seedSharedRoom(
  request: APIRequestContext,
  { api: person }: Person,
  options: { readonly roomVersion?: string } = {},
): Promise<SharedRoom> {
  const { api: witness } = await seedPerson(request, 'Wendy');
  const id = await createRoom(
    request,
    session.hs!,
    witness,
    `Garden ${testResourceId('run')}`,
    { ...options, invite: [person.userId] },
  );
  await membership(request, session.hs!, person, id, 'join');
  return {
    id,
    witness,
    messages: [
      await sendText(request, person, id, 'first'),
      await sendText(request, person, id, 'second'),
    ],
    file: await uploadFile(request, person),
    witnessMessage: await sendText(request, witness, id, 'answer'),
    witnessFile: await uploadFile(request, witness),
  };
}

/** Send `body` once; it also names the request, so that a repeat is the same message. */
async function sendText(
  request: APIRequestContext,
  { headers }: ApiUser,
  roomId: string,
  body: string,
): Promise<string> {
  const sent = await sendWithRetry('send a message', () =>
    request.put(
      `${session.hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${body}`,
      { headers, data: { msgtype: 'm.text', body } },
    ),
  );
  return ((await sent.json()) as { event_id: string }).event_id;
}

async function uploadFile(
  request: APIRequestContext,
  { headers, userId }: ApiUser,
): Promise<string> {
  const uploaded = await sendWithRetry('upload a file', () =>
    request.post(`${session.hs}/_matrix/media/v3/upload?filename=notes.txt`, {
      headers: { ...headers, 'Content-Type': 'text/plain' },
      data: `Notes of ${userId}`,
    }),
  );
  return ((await uploaded.json()) as { content_uri: string }).content_uri;
}

/** What the witness reads in a message now; empty once it was removed. */
async function readAsWitness(
  request: APIRequestContext,
  { id, witness }: SharedRoom,
  eventId: string,
): Promise<unknown> {
  const event = await sendWithRetry('read a message', () =>
    request.get(
      `${session.hs}/_matrix/client/v3/rooms/${encodeURIComponent(id)}/event/${encodeURIComponent(eventId)}`,
      { headers: witness.headers },
    ),
  );
  return ((await event.json()) as { content: unknown }).content;
}

const text = (body: string) => ({ msgtype: 'm.text', body });

async function expectMessagesKept(
  request: APIRequestContext,
  room: SharedRoom,
): Promise<void> {
  const [first, second] = room.messages;
  expect(await readAsWitness(request, room, first!)).toEqual(text('first'));
  expect(await readAsWitness(request, room, second!)).toEqual(text('second'));
}

async function expectMessagesRemoved(
  request: APIRequestContext,
  room: SharedRoom,
): Promise<void> {
  for (const eventId of room.messages) {
    expect(await readAsWitness(request, room, eventId)).toEqual({});
  }
  expect(await readAsWitness(request, room, room.witnessMessage)).toEqual(
    text('answer'),
  );
}

/** Whether the witness can download a file or the server has none; any other answer says neither. */
async function canDownload(
  request: APIRequestContext,
  { witness }: SharedRoom,
  mxc: string,
): Promise<boolean> {
  const response = await request.get(
    `${session.hs}/_matrix/client/v1/media/download/${mxc.slice('mxc://'.length)}`,
    { headers: witness.headers },
  );
  if (response.ok()) return true;
  if (response.status() === 404) return false;
  throw new Error(await describeFailure('download a file', response));
}

/** How many files the server lists for `userId`, asked as `admin`. */
async function fileCount(
  request: APIRequestContext,
  admin: ApiUser,
  { userId }: ApiUser,
): Promise<number> {
  const files = await sendWithRetry('list the files of an account', () =>
    request.get(
      `${session.hs}/_synapse/admin/v1/users/${encodeURIComponent(userId)}/media`,
      { headers: admin.headers },
    ),
  );
  return ((await files.json()) as { total: number }).total;
}

const removeRow = (page: Page) => page.getByTestId('server-admin-user-remove');
const dialog = (page: Page) => page.getByRole('dialog');
const messagesBox = (page: Page) =>
  page.getByRole('checkbox', { name: 'Messages' });
const filesBox = (page: Page) => page.getByRole('checkbox', { name: 'Files' });
const accountSwitch = (page: Page, name: 'Suspended' | 'Locked') =>
  page.getByRole('switch', { name });
const confirm = (page: Page) => page.getByTestId('alert-confirm').click();
const typedId = (page: Page) => page.getByTestId('server-admin-remove-typed');
const submit = (page: Page) => page.getByTestId('server-admin-remove-submit');
const status = (page: Page) => page.getByTestId('server-admin-removal-status');
const messagesProblem = (page: Page) =>
  page.getByTestId('server-admin-removal-messages-problem');

const MESSAGES_REMOVED =
  'Their messages were removed from the rooms your server lists for them.';
/** Of `seedSharedRoom`: the two messages, and the person's joining of the room. */
const MESSAGES_LEFT =
  "3 messages or room joins couldn't be removed. Some servers can't remove them from rooms the person has left, or while the person is suspended.";
const SUSPENDED_WARNING =
  "Some servers can't remove messages while someone is suspended. To be sure, lock them and lift the suspension first.";
const FILES_DELETED = 'Their files were deleted.';
/** The page asks how it went only every two seconds. */
const REMOVAL = { timeout: 30_000 };

test.describe("Remove a person's messages and files", () => {
  test.skip(!session.available, 'needs a homeserver');

  test("removes both, and nothing of anyone else's", async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'remove');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Mallory');
    const room = await seedSharedRoom(request, person);
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);

    await removeRow(page).click();
    await expect(messagesBox(page)).toBeChecked();
    await expect(filesBox(page)).toBeChecked();
    await expect(dialog(page)).toContainText('1 file they uploaded');
    await typedId(page).fill(person.api.userId);
    await submit(page).click();
    await expect(status(page)).toContainText(MESSAGES_REMOVED, REMOVAL);
    await expect(status(page)).toContainText(FILES_DELETED);

    await expectMessagesRemoved(request, room);
    expect(await fileCount(request, adminApi, person.api)).toBe(0);
    expect(await canDownload(request, room, room.file)).toBe(false);
    expect(await canDownload(request, room, room.witnessFile)).toBe(true);
  });

  test('removes nothing when another ID is typed', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'mistype');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Trudy');
    const room = await seedSharedRoom(request, person);
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);
    const changes: string[] = [];
    page.on('request', (sent) => {
      if (sent.url().includes('/_synapse/admin/') && sent.method() !== 'GET') {
        changes.push(`${sent.method()} ${sent.url()}`);
      }
    });

    await removeRow(page).click();
    await typedId(page).fill(room.witness.userId);
    await submit(page).click();
    await expect(page.getByTestId('server-admin-remove-mismatch')).toHaveText(
      "That doesn't match their user ID.",
    );
    await page.getByTestId('server-admin-remove-cancel').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(status(page)).toHaveText('');

    expect(changes).toEqual([]);
    await expectMessagesKept(request, room);
    expect(await fileCount(request, adminApi, person.api)).toBe(1);
  });

  test('removes only the messages, also from a room the person has left if the server can, and tells it again on return', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'left');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Lena');
    const room = await seedSharedRoom(request, person);
    await membership(request, session.hs!, person.api, room.id, 'leave');
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);

    await removeRow(page).click();
    await filesBox(page).click();
    await typedId(page).fill(person.api.userId);
    await submit(page).click();

    if (session.kind === 'synapse') {
      await expect(status(page)).toHaveText(MESSAGES_REMOVED, REMOVAL);
      await expectMessagesRemoved(request, room);
    } else {
      await expect(messagesProblem(page)).toHaveText(MESSAGES_LEFT, REMOVAL);
      await expect(status(page)).toHaveText('');
      await expectMessagesKept(request, room);
    }
    expect(await fileCount(request, adminApi, person.api)).toBe(1);

    await page.reload();
    await expect(status(page)).toContainText('Last removal: ');
    await expect(status(page)).toContainText(
      session.kind === 'synapse' ? MESSAGES_REMOVED : MESSAGES_LEFT,
    );
    await expect(messagesProblem(page)).toHaveCount(0);
  });

  test('removes the messages of a suspended person, if need be after locking them instead', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'suspended');
    const person = await seedPerson(request, 'Sybil');
    // Synapse can remove a suspended person's messages from rooms of version 11 and later.
    const room = await seedSharedRoom(request, person, { roomVersion: '10' });
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);
    await accountSwitch(page, 'Suspended').click();
    await confirm(page);
    await expect(accountSwitch(page, 'Suspended')).toBeChecked();

    await removeRow(page).click();
    await expect(dialog(page)).toContainText(SUSPENDED_WARNING);
    await typedId(page).fill(person.api.userId);
    await submit(page).click();

    if (session.kind === 'synapse') {
      await expect(messagesProblem(page)).toHaveText(MESSAGES_LEFT, REMOVAL);
      await expectMessagesKept(request, room);

      await accountSwitch(page, 'Locked').click();
      await confirm(page);
      await expect(accountSwitch(page, 'Locked')).toBeChecked();
      await accountSwitch(page, 'Suspended').click();
      await confirm(page);
      await expect(accountSwitch(page, 'Suspended')).not.toBeChecked();

      await removeRow(page).click();
      await expect(dialog(page)).not.toContainText(SUSPENDED_WARNING);
      await typedId(page).fill(person.api.userId);
      await submit(page).click();
    }
    await expect(status(page)).toContainText(MESSAGES_REMOVED, REMOVAL);
    await expect(messagesProblem(page)).toHaveCount(0);
    await expectMessagesRemoved(request, room);
  });
});

test.describe("Remove a deactivated person's messages", () => {
  test.skip(!session.available, 'needs a homeserver');
  test.skip(
    session.kind !== 'synapse',
    "Tuwunel can't remove messages once a person has left",
  );

  test('removes them from the rooms they were taken out of', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'gone');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Gustav');
    const room = await seedSharedRoom(request, person);
    await deactivate(request, adminApi, person.api);
    await expect
      .poll(() => membershipSeenByWitness(request, room, person.api))
      .toBe('leave');
    await signInWithServerAdminOn(page, admin);
    await page.goto(`/admin/users/${urlSegment(person.api.userId)}`);
    await expect(page.getByTestId('server-admin-item-badges')).toHaveText(
      'Deactivated',
    );

    await removeRow(page).click();
    await typedId(page).fill(person.api.userId);
    await submit(page).click();
    await expect(status(page)).toContainText(MESSAGES_REMOVED, REMOVAL);
    await expectMessagesRemoved(request, room);
  });
});

test.describe("Remove a person's messages and files on a phone", () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');

  test('fits the dialog on the screen and removes both', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone-remove');
    const adminApi = await apiSession(request, admin);
    const person = await seedPerson(request, 'Petra');
    const room = await seedSharedRoom(request, person);
    await signInWithServerAdminOn(page, admin);
    await openUser(page, person);

    await removeRow(page).click();
    await expect(dialog(page)).toBeInViewport({ ratio: 1 });
    expect(
      await dialog(page).evaluate(
        (node) => node.scrollWidth - node.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await expect(messagesBox(page)).toBeFocused();
    await expect(messagesBox(page)).toBeInViewport({ ratio: 1 });
    await expect(submit(page)).toBeInViewport({ ratio: 1 });
    await page.getByTestId('server-admin-remove-close').click();

    // On a short screen the choices must not start scrolled away.
    await page.setViewportSize({ width: 390, height: 500 });
    await removeRow(page).click();
    await expect(messagesBox(page)).toBeFocused();
    await expect(messagesBox(page)).toBeInViewport({ ratio: 1 });
    await typedId(page).fill(person.api.userId);
    await submit(page).click();
    await expect(status(page)).toContainText(MESSAGES_REMOVED, REMOVAL);
    await expect(status(page)).toContainText(FILES_DELETED);

    await expectMessagesRemoved(request, room);
    expect(await fileCount(request, adminApi, person.api)).toBe(0);
  });
});

async function deactivate(
  request: APIRequestContext,
  admin: ApiUser,
  { userId }: ApiUser,
): Promise<void> {
  await sendWithRetry('deactivate an account', () =>
    request.post(
      `${session.hs}/_synapse/admin/v1/deactivate/${encodeURIComponent(userId)}`,
      { headers: admin.headers, data: { erase: false } },
    ),
  );
}

async function membershipSeenByWitness(
  request: APIRequestContext,
  { id, witness }: SharedRoom,
  { userId }: ApiUser,
): Promise<string> {
  const member = await sendWithRetry('read a membership', () =>
    request.get(
      `${session.hs}/_matrix/client/v3/rooms/${encodeURIComponent(id)}/state/m.room.member/${encodeURIComponent(userId)}`,
      { headers: witness.headers },
    ),
  );
  return ((await member.json()) as { membership: string }).membership;
}
