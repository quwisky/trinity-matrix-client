import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../fixtures.mts';
import {
  homeserverSession,
  login,
  seedPreference,
} from '../../support/app.mts';
import {
  apiLogin,
  registerUser,
  type ApiUser,
} from '../../support/account.mts';
import { sendWithRetry } from './cs-api.mts';

// Shared by the sliding sync journeys ("Faster sync (sliding sync)", Settings › Experimental).
export const session = homeserverSession();
export const FLAG_KEY = 'trinity.flags.sliding-sync';
export const FEATURE = 'org.matrix.simplified_msc3575';
export const SLIDING_SYNC = `**/${FEATURE}/sync*`;

const hs = session.hs as string;

export const skipUnlessAdvertised = async (request: APIRequestContext) => {
  const versions = (await (
    await request.get(`${hs}/_matrix/client/versions`)
  ).json()) as { unstable_features?: Record<string, boolean> };
  test.skip(
    versions.unstable_features?.[FEATURE] !== true,
    'the homeserver does not advertise sliding sync',
  );
};

export const roomApi = (roomId: string) =>
  `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;

export const signIn = async (
  page: Page,
  user: string,
  pass: string,
): Promise<void> => {
  await seedPreference(page, FLAG_KEY, 'true');
  await login(page, { available: true, hs, user, pass });
};

/** The names of `user`'s snapshot databases that exist. */
export const snapshotDatabaseNames = (page: Page, user: string) =>
  page.evaluate(
    async (localpart) =>
      (await indexedDB.databases())
        .map((d) => d.name ?? '')
        .filter((n) => n.startsWith(`trinity-sliding-sync:@${localpart}:`)),
    user,
  );

/** Reads the `rooms` store of `user`'s snapshot database: one room, or every key without `roomId`. */
const readSnapshotRooms = (page: Page, user: string, roomId?: string) =>
  page.evaluate(
    async ({ localpart, roomId }) => {
      const dbs = await indexedDB.databases();
      const name = dbs
        .map((d) => d.name ?? '')
        .find((n) => n.startsWith(`trinity-sliding-sync:@${localpart}:`));
      if (!name) return undefined;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        if (!db.objectStoreNames.contains('rooms')) return undefined;
        const rooms = db.transaction('rooms', 'readonly').objectStore('rooms');
        return await new Promise<unknown>((resolve, reject) => {
          const req =
            roomId === undefined ? rooms.getAllKeys() : rooms.get(roomId);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    },
    { localpart: user, roomId },
  );

/** The room ids saved in `user`'s snapshot database; none before it exists. */
export const snapshotRoomIds = async (page: Page, user: string) =>
  ((await readSnapshotRooms(page, user)) as string[] | undefined) ?? [];

/** The name and state event types saved for `roomId`, or `null` when the snapshot lacks it. */
export const savedRoom = async (page: Page, user: string, roomId: string) => {
  const room = (await readSnapshotRooms(page, user, roomId)) as
    | {
        fields: { name?: string };
        requiredState: { type: string }[];
        chunks: { events: { type: string; state_key?: string }[] }[];
      }
    | undefined;
  if (!room) return null;
  const timelineState = room.chunks
    .flatMap((chunk) => chunk.events)
    .filter((event) => event.state_key !== undefined);
  return {
    name: room.fields.name,
    stateTypes: [...room.requiredState, ...timelineState].map((e) => e.type),
  };
};

// The snapshot database holds every saved room, so a reload starts from it.
export const waitForSnapshot = (page: Page, user: string, rooms: number) =>
  expect
    .poll(async () => (await snapshotRoomIds(page, user)).length, {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(rooms);

export const channel = (page: Page, name: string) =>
  page.locator('.channel', { hasText: name }).first();

export const expectRooms = async (
  page: Page,
  names: string[],
  timeout: number,
) => {
  await page.getByTestId('rail-rooms').click();
  for (const name of names) {
    await expect(channel(page, name)).toBeVisible({ timeout });
  }
};

/** A fresh account that owns `rooms` private rooms, named `<label> <runId> <nn>`. */
export async function registerWithRooms(
  request: APIRequestContext,
  label: string,
  rooms: number,
): Promise<{
  user: string;
  pass: string;
  me: ApiUser;
  rooms: { roomId: string; name: string }[];
}> {
  const runId = testResourceId('run');
  const user = `sliding-${label}-${runId}`;
  const pass = `${user}-pass`;
  await registerUser(request, user, pass);
  const me = await apiLogin(request, hs, user, pass);
  const created: { roomId: string; name: string }[] = [];
  for (let i = 0; i < rooms; i += 1) {
    const name = `Sliding ${label} ${runId} ${String(i).padStart(2, '0')}`;
    const response = await sendWithRetry(`create room ${i}`, () =>
      request.post(`${hs}/_matrix/client/v3/createRoom`, {
        headers: me.headers,
        data: { name, preset: 'private_chat' },
      }),
    );
    const { room_id: roomId } = (await response.json()) as { room_id: string };
    created.push({ roomId, name });
  }
  return { user, pass, me, rooms: created };
}
