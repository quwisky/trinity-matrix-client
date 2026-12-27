import {
  ClientEvent,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import {
  SlidingSyncEvent,
  SlidingSyncState,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { subscribeImagePackRooms } from './sliding-sync';

const PACK_ROOMS_TYPE = 'm.image_pack.rooms';
const LEGACY_PACK_ROOMS_TYPE = 'im.ponies.emote_rooms';
/** As many as the pickers show packs; every request names each of these rooms. */
const MAX_PACK_ROOMS = 100;

/**
 * Keeps the packs of the rooms the person added them from loaded, without opening those rooms:
 * the room list leaves pack state out, since it would come for every room.
 */
export function followImagePackRooms(
  client: MatrixClient,
  slidingSync: SlidingSync,
): void {
  const update = (): void =>
    subscribeImagePackRooms(slidingSync, imagePackRooms(client));
  client.on(ClientEvent.AccountData, (event) => {
    const type = event.getType();
    if (type === PACK_ROOMS_TYPE || type === LEGACY_PACK_ROOMS_TYPE) update();
  });
  // A named room may load, or be left, in any answer.
  slidingSync.on(SlidingSyncEvent.Lifecycle, (state) => {
    if (state === SlidingSyncState.Complete) update();
  });
}

/** Joined rooms only: the list already covers them, so naming one adds nothing but its packs. */
function imagePackRooms(client: MatrixClient): string[] {
  // The SDK types account data over spec events only.
  const accountData = client.getAccountData.bind(client) as (
    type: string,
  ) => MatrixEvent | undefined;
  const content: unknown = (
    accountData(PACK_ROOMS_TYPE) ?? accountData(LEGACY_PACK_ROOMS_TYPE)
  )?.getContent();
  const rooms = isRecord(content) ? content['rooms'] : undefined;
  if (!isRecord(rooms)) return [];
  return Object.keys(rooms)
    .filter((roomId) => {
      const packs = rooms[roomId];
      return (
        // The SDK looks rooms up in a plain object: `constructor` would find something.
        roomId.startsWith('!') &&
        isRecord(packs) &&
        Object.keys(packs).length > 0 &&
        client.getRoom(roomId)?.getMyMembership() === 'join'
      );
    })
    .sort()
    .slice(0, MAX_PACK_ROOMS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
