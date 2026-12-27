import {
  EventTimeline,
  MatrixEvent,
  Room,
  createClient,
  type IEvent,
} from 'matrix-js-sdk';
import { MatrixRTCSession } from 'matrix-js-sdk/lib/matrixrtc';
import { describe, expect, it } from 'vitest';
import { roomCall } from './room-projection';

const ROOM = '!r:hs';
const BOB = '@bob:hs';
const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.now();
const joined = {
  application: 'm.call',
  call_id: '',
  scope: 'm.room',
  device_id: 'B',
  focus_active: { type: 'livekit', focus_selection: 'oldest_membership' },
  foci_preferred: [],
};

describe('roomCall over room state', () => {
  it.each<[string, number, Record<string, unknown>, number]>([
    ['a member without a lifetime', HOUR_MS, joined, 1],
    ['the same after four hours', 5 * HOUR_MS, joined, 0],
    ['an updated member', 0, { ...joined, created_ts: NOW - HOUR_MS }, 1],
    [
      'an updated member whose lifetime has passed',
      0,
      { ...joined, created_ts: NOW - 2 * HOUR_MS, expires: HOUR_MS },
      0,
    ],
    ['an empty list of an early group call', HOUR_MS, { 'm.calls': [] }, 0],
    ['a list of memberships', HOUR_MS, { memberships: [joined] }, 0],
    ['another call', HOUR_MS, { ...joined, call_id: 'other' }, 0],
    ['a list of foci without types', 0, { ...joined, foci_preferred: [{}] }, 0],
    ['foci that are no list', 0, { ...joined, foci_preferred: 'x' }, 0],
    ['a member without foci', 0, { ...joined, foci_preferred: undefined }, 1],
    ['a malformed scope', 0, { ...joined, scope: 1 }, 0],
    ['a member without a focus', 0, { ...joined, focus_active: undefined }, 0],
  ])('counts %s as the SDK does', async (_, age, content, expected) => {
    const room = roomWith([bobIs('join'), callMember(content, age)]);

    expect(await sdkCount(room)).toBe(expected);
    expect(roomCall(room, Date.now()).count).toBe(expected);
  });

  it.each([
    ['join', 1],
    ['leave', 0],
    ['ban', 0],
  ])(
    'counts a caller whose room membership is %s as the SDK does',
    async (membership, expected) => {
      const inState = roomWith([bobIs(membership), callMember(joined)]);
      expect(await sdkCount(inState)).toBe(expected);
      expect(roomCall(inState, Date.now()).count).toBe(expected);

      const sticky = roomWith([bobIs(membership)]);
      sticky._unstable_addStickyEvents([stickyMember()]);
      expect(await sdkCount(sticky)).toBe(expected);
      expect(roomCall(sticky, Date.now()).count).toBe(expected);
    },
  );

  // The SDK leaves these out: a call membership beside one means the join has yet to arrive.
  it.each(['invite', 'knock'])(
    'counts a caller this device still holds as %s',
    (membership) => {
      const room = roomWith([bobIs(membership), callMember(joined)]);
      expect(roomCall(room, Date.now()).count).toBe(1);
    },
  );

  it('counts a caller whose room membership has not loaded', () => {
    const room = roomWith([callMember(joined)]);
    expect(roomCall(room, Date.now()).count).toBe(1);
  });
});

function roomWith(state: MatrixEvent[]): Room {
  const client = createClient({ baseUrl: 'https://hs', userId: '@me:hs' });
  const room = new Room(ROOM, client, '@me:hs');
  room
    .getLiveTimeline()
    .getState(EventTimeline.FORWARDS)
    ?.setStateEvents(state);
  return room;
}

function bobIs(membership: string): MatrixEvent {
  return sentByBob({
    type: 'm.room.member',
    state_key: BOB,
    content: { membership },
  });
}

function callMember(content: Record<string, unknown>, age = 0): MatrixEvent {
  return sentByBob({
    type: 'org.matrix.msc3401.call.member',
    state_key: '_@bob:hs_B_m.call',
    origin_server_ts: NOW - age,
    content: { ...content },
  });
}

function stickyMember(): MatrixEvent {
  return sentByBob({
    type: 'm.rtc.member',
    msc4354_sticky: { duration_ms: HOUR_MS },
    content: {
      slot_id: 'm.call#ROOM',
      application: { type: 'm.call' },
      member: { user_id: BOB, device_id: 'B', id: 'b', membership: 'join' },
      transports: { published: [], can_subscribe: [] },
      msc4354_sticky_key: 'b',
    },
  });
}

function sentByBob(event: Partial<IEvent>): MatrixEvent {
  return new MatrixEvent({
    event_id: `$${event.type}`,
    room_id: ROOM,
    sender: BOB,
    origin_server_ts: NOW,
    ...event,
  });
}

async function sdkCount(room: Room): Promise<number> {
  const members = await MatrixRTCSession.sessionMembershipsForSlot(room, {
    application: 'm.call',
    id: 'ROOM',
  });
  return members.length;
}
