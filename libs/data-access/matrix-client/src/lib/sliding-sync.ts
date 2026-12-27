import {
  EventType,
  SlidingSyncEvent,
  type MatrixClient,
  type MatrixError,
} from 'matrix-js-sdk';
import { POLICY_RULE_EVENT_TYPES } from '@trinity/util/matrix';
import {
  MSC3575_STATE_KEY_LAZY,
  MSC3575_STATE_KEY_ME,
  MSC3575_WILDCARD,
  SlidingSync,
  SlidingSyncState,
  type MSC3575List,
} from 'matrix-js-sdk/lib/sliding-sync';

export const SLIDING_SYNC_FEATURE = 'org.matrix.simplified_msc3575';

const LIST_KEY = 'all_rooms';
const FIRST_RANGE_END = 19;
const GROWTH_STEP = 100;
const ROOM_TIMELINE_LIMIT = 50;
/**
 * As many as classic sync asks for. What a room gets beyond this between two polls arrives as
 * history, which raises no notification and records no mention.
 */
const LIST_TIMELINE_LIMIT = 20;
const POLL_TIMEOUT_MS = 20_000;

type RequiredState = [string, string][];

const LIST_REQUIRED_STATE: RequiredState = [
  [EventType.RoomJoinRules, ''],
  [EventType.RoomAvatar, ''],
  [EventType.RoomCanonicalAlias, ''],
  [EventType.RoomTombstone, ''],
  [EventType.RoomEncryption, ''],
  [EventType.RoomCreate, ''],
  [EventType.SpaceChild, MSC3575_WILDCARD],
  [EventType.SpaceParent, MSC3575_WILDCARD],
  [EventType.RoomMember, MSC3575_STATE_KEY_ME],
  // Senders in the timeline, and member changes while there is no gap: a caller held as having
  // left does not ring.
  [EventType.RoomMember, MSC3575_STATE_KEY_LAZY],
  [EventType.RoomTopic, ''],
  [EventType.RoomPowerLevels, ''],
  // The app writes these back as a whole: one it does not hold is erased for everyone.
  [EventType.RoomPinnedEvents, ''],
  [EventType.RoomServerAcl, ''],
  [EventType.RoomHistoryVisibility, ''],
  [EventType.RoomGuestAccess, ''],
  ['org.matrix.msc3401.call.member', MSC3575_WILDCARD],
  // Ban-list rules, so a watched policy room's rules arrive without opening the room.
  ...Object.values(POLICY_RULE_EVENT_TYPES)
    .flat()
    .map((type): [string, string] => [type, MSC3575_WILDCARD]),
];

const IMAGE_PACK_STATE_TYPES = ['m.room.image_pack', 'im.ponies.room_emotes'];

/** What an open unencrypted room shows beyond the list's state: widgets, image packs, bridges. */
const OPEN_ROOM_STATE_TYPES = [
  'im.vector.modular.widgets',
  ...IMAGE_PACK_STATE_TYPES,
  'm.bridge',
  'uk.half-shot.bridge',
];

/** The server forgot the connection; the SDK dropped `pos`, so the next request starts afresh. */
export function isConnectionReset(err?: Error): boolean {
  return (err as { httpStatus?: number } | undefined)?.httpStatus === 400;
}

/** The next `[0, newEnd]` window, or `null` once it already covers `count` rooms. */
export function nextRoomRange(
  end: number,
  count: number,
): [number, number] | null {
  if (end >= count - 1) return null;
  return [0, Math.min(end + GROWTH_STEP, count - 1)];
}

/**
 * The SDK's loop reports only a failure that has an HTTP status, so without this a lost
 * connection would leave the client's sync state at `SYNCING`. Only an answer clears that state,
 * so after a failure each request asks for one at once instead of a long poll.
 */
function reportingLostConnection(
  client: MatrixClient,
  report: (error: Error) => void,
): MatrixClient {
  let failed = false;
  const request: MatrixClient['slidingSync'] = async (
    body,
    proxyUrl,
    signal,
  ) => {
    try {
      const response = await client.slidingSync(
        failed ? { ...body, timeout: 0 } : body,
        proxyUrl,
        signal,
      );
      failed = false;
      return response;
    } catch (error) {
      if (!signal?.aborted) {
        failed = true;
        if (!(error as MatrixError).httpStatus) report(error as Error);
      }
      throw error;
    }
  };
  // The loop calls nothing else on its client.
  return { slidingSync: request } as MatrixClient;
}

/**
 * `listCovered` is true while the latest response arrived for a window that already held
 * every room, so the client knows the whole list rather than its first page. `rangeEnd` starts
 * the window where a saved one ended, so a resumed connection keeps its range.
 */
export function createSlidingSync(
  client: MatrixClient,
  options: { rangeEnd?: number } = {},
): {
  slidingSync: SlidingSync;
  listCovered: () => boolean;
  rangeEnd: () => number;
} {
  let covered = false;
  const list: MSC3575List = {
    ranges: [[0, options.rangeEnd ?? FIRST_RANGE_END]],
    timeline_limit: LIST_TIMELINE_LIMIT,
    required_state: LIST_REQUIRED_STATE,
  };
  const slidingSync: SlidingSync = new SlidingSync(
    client.baseUrl,
    new Map([[LIST_KEY, list]]),
    { timeline_limit: ROOM_TIMELINE_LIMIT, required_state: [] },
    reportingLostConnection(client, (error) =>
      slidingSync.emit(
        SlidingSyncEvent.Lifecycle,
        SlidingSyncState.RequestFinished,
        null,
        error,
      ),
    ),
    POLL_TIMEOUT_MS,
  );
  slidingSync.addCustomSubscription('encrypted', {
    timeline_limit: ROOM_TIMELINE_LIMIT,
    required_state: [[MSC3575_WILDCARD, MSC3575_WILDCARD]],
  });
  slidingSync.addCustomSubscription('unencrypted', {
    timeline_limit: ROOM_TIMELINE_LIMIT,
    required_state: [
      [EventType.RoomMember, MSC3575_STATE_KEY_ME],
      [EventType.RoomMember, MSC3575_STATE_KEY_LAZY],
      // A wildcard type would make the homeserver send every member.
      ...OPEN_ROOM_STATE_TYPES.map((type): [string, string] => [
        type,
        MSC3575_WILDCARD,
      ]),
    ],
  });
  slidingSync.addCustomSubscription('image-packs', {
    // The server takes the larger limit of the list and this, so the room's timeline is the list's.
    timeline_limit: 0,
    required_state: IMAGE_PACK_STATE_TYPES.map((type): [string, string] => [
      type,
      MSC3575_WILDCARD,
    ]),
  });
  const rangeEnd = (): number =>
    slidingSync.getListParams(LIST_KEY)?.ranges[0]?.[1] ?? 0;
  slidingSync.on(SlidingSyncEvent.Lifecycle, (state, _resp, err) => {
    if (state === SlidingSyncState.RequestFinished && isConnectionReset(err)) {
      covered = false;
    }
    // The server applies each request alone, but the SDK names the open room only once: later
    // state, such as a member who was removed, would never arrive.
    slidingSync['confirmedRoomSubscriptions'].clear();
    if (state !== SlidingSyncState.Complete) return;
    const count = slidingSync.getListData(LIST_KEY)?.joinedCount ?? 0;
    const next = nextRoomRange(rangeEnd(), count);
    covered = !next;
    if (next) slidingSync.setListRanges(LIST_KEY, [next]);
  });
  return { slidingSync, listCovered: () => covered, rangeEnd };
}

interface Subscriptions {
  readonly openRoom: string | null;
  readonly packRooms: readonly string[];
}

const NO_SUBSCRIPTIONS: Subscriptions = { openRoom: null, packRooms: [] };
const subscriptions = new WeakMap<SlidingSync, Subscriptions>();

/** Names the open room and the image-pack rooms; a room that is both stays loaded in full. */
function subscribe(slidingSync: SlidingSync, next: Subscriptions): void {
  const { openRoom, packRooms } = next;
  subscriptions.set(slidingSync, next);
  for (const roomId of packRooms) {
    if (roomId !== openRoom) {
      slidingSync.useCustomSubscription(roomId, 'image-packs');
    }
  }
  slidingSync.modifyRoomSubscriptions(
    new Set(openRoom ? [openRoom, ...packRooms] : packRooms),
  );
}

/** The room {@link focusRoom} loaded in full, or null. */
export function focusedRoom(slidingSync: SlidingSync): string | null {
  return subscriptions.get(slidingSync)?.openRoom ?? null;
}

/**
 * Loads `roomId` in full as the open room, in place of the one before; `null` clears it. The
 * room need not be known yet: one not loaded gets the all-state `encrypted` subscription, the
 * safe choice.
 */
export function focusRoom(
  slidingSync: SlidingSync,
  roomId: string | null,
  encrypted: boolean,
): void {
  if (roomId) {
    slidingSync.useCustomSubscription(
      roomId,
      encrypted ? 'encrypted' : 'unencrypted',
    );
  }
  const current = subscriptions.get(slidingSync) ?? NO_SUBSCRIPTIONS;
  subscribe(slidingSync, { ...current, openRoom: roomId });
}

/** Loads the image packs of `roomIds`, next to the open room. */
export function subscribeImagePackRooms(
  slidingSync: SlidingSync,
  roomIds: readonly string[],
): void {
  const current = subscriptions.get(slidingSync) ?? NO_SUBSCRIPTIONS;
  const unchanged =
    roomIds.length === current.packRooms.length &&
    roomIds.every((roomId, i) => roomId === current.packRooms[i]);
  // Changing subscriptions aborts the long poll.
  if (unchanged) return;
  subscribe(slidingSync, { ...current, packRooms: roomIds });
}
