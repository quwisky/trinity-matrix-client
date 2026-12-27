import { EventTimeline, MatrixEvent, Room, createClient } from 'matrix-js-sdk';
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
    ['a member without a focus', 0, { ...joined, focus_active: undefined }, 0],
  ])('counts %s as the SDK does', async (_, age, content, expected) => {
    const client = createClient({ baseUrl: 'https://hs', userId: '@me:hs' });
    const room = new Room(ROOM, client, '@me:hs');
    const state = (type: string, stateKey: string, body: object) =>
      new MatrixEvent({
        type,
        state_key: stateKey,
        event_id: `$${type}`,
        room_id: ROOM,
        sender: BOB,
        origin_server_ts: NOW - age,
        content: { ...body },
      });
    room
      .getLiveTimeline()
      .getState(EventTimeline.FORWARDS)
      ?.setStateEvents([
        state('m.room.member', BOB, { membership: 'join' }),
        state('org.matrix.msc3401.call.member', '_@bob:hs_B_m.call', content),
      ]);

    const members = await MatrixRTCSession.sessionMembershipsForSlot(room, {
      application: 'm.call',
      id: 'ROOM',
    });

    expect(members).toHaveLength(expected);
    expect(roomCall(room, Date.now()).count).toBe(expected);
  });
});
