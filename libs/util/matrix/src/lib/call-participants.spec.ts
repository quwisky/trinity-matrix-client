import { callParticipants, type CallMemberEvent } from './call-participants';

/** A membership in room state, as Element Call and Element X write it. */
const joined = {
  application: 'm.call',
  call_id: '',
  device_id: 'A',
  focus_active: { type: 'livekit', focus_selection: 'oldest_membership' },
  foci_preferred: [],
};

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

describe('callParticipants', () => {
  const member = (
    content: Record<string, unknown>,
    ts = 1000,
  ): CallMemberEvent => ({
    type: 'org.matrix.msc3401.call.member',
    origin_server_ts: ts,
    content,
  });

  const sticky = (
    device: string,
    content: Record<string, unknown> = {},
    sender = '@a:hs',
  ): CallMemberEvent => ({
    type: 'm.rtc.member',
    origin_server_ts: 1000,
    sender,
    content: {
      slot_id: 'm.call#ROOM',
      application: { type: 'm.call' },
      member: {
        user_id: sender,
        device_id: device,
        id: `id-${device}`,
        membership: 'join',
      },
      transports: { published: [{ type: 'livekit' }], can_subscribe: [] },
      msc4354_sticky_key: `id-${device}`,
      ...content,
    },
  });

  /** The replacement Element Call 0.30.1 publishes for a device that left. */
  const stickyLeave = (device: string): CallMemberEvent => ({
    ...sticky(device),
    content: {
      slot_id: 'm.call#ROOM',
      member: { id: `id-${device}`, membership: 'leave' },
      msc4354_sticky_key: `id-${device}`,
    },
  });

  describe('sticky members', () => {
    it('counts joined members, without expiry', () => {
      expect(callParticipants([sticky('A'), sticky('B')], 5000)).toEqual({
        count: 2,
        nextExpiryMs: null,
      });
    });

    it('skips the unstable event name, which the embedded Element Call does not read', () => {
      expect(
        callParticipants(
          [{ ...sticky('A'), type: 'org.matrix.msc4143.rtc.member' }],
          5000,
        ).count,
      ).toBe(0);
    });

    it('skips a member that left', () => {
      expect(
        callParticipants(
          [
            stickyLeave('A'),
            {
              ...sticky('B'),
              content: { slot_id: 'm.call#ROOM', msc4354_sticky_key: 'id-B' },
            },
          ],
          5000,
        ).count,
      ).toBe(0);
    });

    it.each([
      ['another application', { application: { type: 'm.other' } }],
      ['another slot', { slot_id: 'm.call#other' }],
      ["another user's id", { member: { user_id: '@b:hs', device_id: 'A' } }],
      ['no transports', { transports: undefined }],
      ['no sticky key', { msc4354_sticky_key: undefined }],
      [
        'only the stable sticky key, which the SDK does not key by',
        { msc4354_sticky_key: undefined, sticky_key: 'id-A' },
      ],
    ])('skips a member with %s', (_, content) => {
      expect(callParticipants([sticky('A', content)], 5000).count).toBe(0);
    });

    it('counts a device once when it is in both forms', () => {
      const state = (device: string, stateKey: string): CallMemberEvent => ({
        ...member({ ...joined, device_id: device }),
        sender: '@a:hs',
        state_key: stateKey,
      });
      expect(
        callParticipants(
          [state('A', '_@a:hs_A_m.call'), sticky('A'), state('B', 'b')],
          5000,
        ).count,
      ).toBe(2);
    });

    it('drops the state event a sticky event shares its key with, as the SDK does', () => {
      const state: CallMemberEvent = {
        ...member(joined),
        sender: '@a:hs',
        state_key: 'id-A',
      };
      expect(callParticipants([state, stickyLeave('A')], 5000).count).toBe(0);
    });
  });

  it('counts live members and reports the earliest expiry', () => {
    expect(
      callParticipants(
        [
          member({ ...joined, expires: 8000 }),
          member({ ...joined, device_id: 'B', expires: 6000 }),
        ],
        5000,
      ),
    ).toEqual({ count: 2, nextExpiryMs: 7000 });
  });

  it('skips left and expired members, and their expiry', () => {
    expect(
      callParticipants(
        [
          member({}),
          member({ ...joined, expires: 3000 }),
          member({ ...joined, expires: 7000 }),
        ],
        5000,
      ),
    ).toEqual({ count: 1, nextExpiryMs: 8000 });
  });

  it('counts the lifetime from the join, not from the latest update', () => {
    const updated = member(
      { ...joined, created_ts: 1000, expires: 5000 },
      4000,
    );
    expect(callParticipants([updated], 5000)).toEqual({
      count: 1,
      nextExpiryMs: 6000,
    });
    expect(callParticipants([updated], 6001).count).toBe(0);
  });

  it('expires a member without a lifetime after four hours', () => {
    expect(callParticipants([member(joined)], 5000)).toEqual({
      count: 1,
      nextExpiryMs: 1000 + FOUR_HOURS_MS,
    });
    expect(callParticipants([member(joined)], 1001 + FOUR_HOURS_MS).count).toBe(
      0,
    );
  });

  it.each([
    ['an empty list of an early group call', { 'm.calls': [] }],
    ['a list of memberships', { memberships: [joined] }],
    ['another application', { ...joined, application: 'm.other' }],
    ['another call of the room', { ...joined, call_id: 'other' }],
    ['no device', { ...joined, device_id: undefined }],
    ['no focus', { ...joined, focus_active: undefined }],
    ['a malformed join time', { ...joined, created_ts: '1' }],
  ])('skips a state event with %s', (_, content) => {
    expect(callParticipants([member(content)], 5000)).toEqual({
      count: 0,
      nextExpiryMs: null,
    });
  });

  it('ignores other event types', () => {
    expect(
      callParticipants([{ ...member(joined), type: 'm.room.member' }], 5000),
    ).toEqual({ count: 0, nextExpiryMs: null });
  });
});
