import { callParticipants, type CallMemberEvent } from './call-participants';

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
      member: { user_id: sender, device_id: device, id: `id-${device}` },
      transports: { published: [{ type: 'livekit' }], can_subscribe: [] },
      msc4354_sticky_key: `id-${device}`,
      ...content,
    },
  });

  describe('sticky members', () => {
    it('counts a joined member under either event name, without expiry', () => {
      expect(
        callParticipants(
          [
            sticky('A'),
            { ...sticky('B'), type: 'org.matrix.msc4143.rtc.member' },
          ],
          5000,
        ),
      ).toEqual({ count: 2, nextExpiryMs: null });
    });

    it('skips a member that left', () => {
      const leave = { id: 'id-A', membership: 'leave' };
      expect(
        callParticipants(
          [
            sticky('A', { member: leave }),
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
    ])('skips a member with %s', (_, content) => {
      expect(callParticipants([sticky('A', content)], 5000).count).toBe(0);
    });

    it('counts a device once when it is in both forms', () => {
      const state = (device: string, stateKey: string): CallMemberEvent => ({
        ...member({ device_id: device, application: 'm.call' }),
        sender: '@a:hs',
        state_key: stateKey,
      });
      expect(
        callParticipants(
          [state('A', '_@a:hs_A_m.call'), sticky('A'), state('B', 'b')],
          5000,
        ).count,
      ).toBe(2);
      expect(
        callParticipants(
          [
            sticky('A'),
            { ...sticky('A'), type: 'org.matrix.msc4143.rtc.member' },
          ],
          5000,
        ).count,
      ).toBe(1);
    });

    it('drops the state event a sticky event shares its key with, as the SDK does', () => {
      const state: CallMemberEvent = {
        ...member({ device_id: 'A' }),
        sender: '@a:hs',
        state_key: 'id-A',
      };
      const left = sticky('A', { member: { id: 'id-A', membership: 'leave' } });
      expect(callParticipants([state, left], 5000).count).toBe(0);
    });
  });

  it('counts live members and reports the earliest expiry', () => {
    expect(
      callParticipants(
        [member({ expires_ts: 9000 }), member({ expires_ts: 7000 })],
        5000,
      ),
    ).toEqual({ count: 2, nextExpiryMs: 7000 });
  });

  it('skips left and expired members, and their expiry', () => {
    expect(
      callParticipants(
        [
          member({}),
          member({ expires_ts: 4000 }),
          member({ expires_ts: 8000 }),
        ],
        5000,
      ),
    ).toEqual({ count: 1, nextExpiryMs: 8000 });
  });

  it('resolves a relative expires from origin_server_ts', () => {
    expect(callParticipants([member({ expires: 5000 }, 1000)], 5000)).toEqual({
      count: 1,
      nextExpiryMs: 6000,
    });
  });

  it('counts every entry of a legacy memberships array without expiry', () => {
    expect(callParticipants([member({ memberships: [{}, {}] })], 5000)).toEqual(
      { count: 2, nextExpiryMs: null },
    );
    expect(callParticipants([member({ memberships: [] })], 5000).count).toBe(0);
  });

  it('counts a member without expiry fields', () => {
    expect(callParticipants([member({ application: 'm.call' })], 5000)).toEqual(
      { count: 1, nextExpiryMs: null },
    );
  });

  it('ignores other event types', () => {
    expect(
      callParticipants([{ ...member({ a: 1 }), type: 'm.room.member' }], 5000),
    ).toEqual({ count: 0, nextExpiryMs: null });
  });
});
