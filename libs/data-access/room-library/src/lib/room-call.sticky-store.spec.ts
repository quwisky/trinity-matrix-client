import {
  MatrixEvent,
  Room,
  RoomStickyEventsEvent,
  createClient,
} from 'matrix-js-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomCall } from './room-projection';

const ROOM = '!r:hs';
const BOB = '@bob:hs';
const STICKY_MS = 60_000;

/** A sticky `m.rtc.member` event as a sync delivers it, in the shapes Element Call 0.30.1 sends. */
function member(id: string, leave = false): MatrixEvent {
  return new MatrixEvent({
    type: 'm.rtc.member',
    event_id: id,
    room_id: ROOM,
    sender: BOB,
    origin_server_ts: Date.now(),
    msc4354_sticky: { duration_ms: STICKY_MS },
    content: leave
      ? {
          slot_id: 'm.call#ROOM',
          member: { id: 'bob-1', membership: 'leave' },
          msc4354_sticky_key: 'bob-1',
        }
      : {
          slot_id: 'm.call#ROOM',
          application: { type: 'm.call' },
          member: {
            user_id: BOB,
            device_id: 'B',
            id: 'bob-1',
            membership: 'join',
          },
          transports: {
            published: [{ type: 'livekit' }],
            can_subscribe: ['livekit'],
          },
          msc4354_sticky_key: 'bob-1',
        },
  });
}

describe("roomCall over the SDK's sticky event store", () => {
  let room: Room;
  let updates: number;
  const count = (): number => roomCall(room, Date.now()).count;

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    const client = createClient({ baseUrl: 'https://hs', userId: '@me:hs' });
    room = new Room(ROOM, client, '@me:hs');
    updates = 0;
    room.on(RoomStickyEventsEvent.Update, () => updates++);
  });

  afterEach(() => vi.useRealTimers());

  it('counts a join, and not once a leave replaces it under the same sticky key', () => {
    room._unstable_addStickyEvents([member('$join')]);
    expect([updates, count()]).toEqual([1, 1]);

    vi.setSystemTime(Date.now() + 1_000);
    room._unstable_addStickyEvents([member('$leave', true)]);
    expect([updates, count()]).toEqual([2, 0]);
  });

  it('stops counting a join when it expires, and the room reports the update', () => {
    room._unstable_addStickyEvents([member('$join')]);
    expect(count()).toBe(1);

    vi.advanceTimersByTime(STICKY_MS);
    expect([updates, count()]).toEqual([2, 0]);
  });
});
