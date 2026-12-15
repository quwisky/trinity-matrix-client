import {
  EventType,
  SlidingSyncEvent,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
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
  [EventType.RoomTopic, ''],
  [EventType.RoomPowerLevels, ''],
];

/** The next `[0, newEnd]` window, or `null` once it already covers `count` rooms. */
export function nextRoomRange(
  end: number,
  count: number,
): [number, number] | null {
  if (end >= count - 1) return null;
  return [0, Math.min(end + GROWTH_STEP, count - 1)];
}

export function createSlidingSync(client: MatrixClient): SlidingSync {
  const list: MSC3575List = {
    ranges: [[0, FIRST_RANGE_END]],
    timeline_limit: 1,
    required_state: LIST_REQUIRED_STATE,
  };
  const slidingSync = new SlidingSync(
    client.baseUrl,
    new Map([[LIST_KEY, list]]),
    { timeline_limit: ROOM_TIMELINE_LIMIT, required_state: [] },
    client,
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
    ],
  });
  slidingSync.on(SlidingSyncEvent.Lifecycle, (state) => {
    if (state !== SlidingSyncState.Complete) return;
    const count = slidingSync.getListData(LIST_KEY)?.joinedCount ?? 0;
    const end = slidingSync.getListParams(LIST_KEY)?.ranges[0]?.[1] ?? 0;
    const next = nextRoomRange(end, count);
    if (next) slidingSync.setListRanges(LIST_KEY, [next]);
  });
  return slidingSync;
}

/** Makes `room` the only room subscription; `null` clears it. */
export function focusRoom(slidingSync: SlidingSync, room: Room | null): void {
  if (room) {
    slidingSync.useCustomSubscription(
      room.roomId,
      room.hasEncryptionStateEvent() ? 'encrypted' : 'unencrypted',
    );
  }
  slidingSync.modifyRoomSubscriptions(new Set(room ? [room.roomId] : []));
}
