import { describe, expect, it } from 'vitest';
import { toRoomAdmins, type RoomPerson } from './room-admins.model';

const ME = '@me:one.example';
const ANNA = '@anna:one.example';
const BOB = '@bob:one.example';
const TOM = '@tom:one.example';
const ZOE = '@zoe:one.example';
const VIK = '@vik:two.example';
const ROOM = '!room:one.example';

const event = (
  type: string,
  content: unknown,
  stateKey = '',
  sender = TOM,
) => ({
  type,
  state_key: stateKey,
  sender,
  content,
});
const member = (userId: string, displayname?: string, membership = 'join') =>
  event('m.room.member', { membership, displayname }, userId, userId);
const powers = (content: object) => event('m.room.power_levels', content);
/** `content` holds the version; the sender is Tom. */
const created = (content: object) => event('m.room.create', content);

const collator = new Intl.Collator('en');
const admins = (...state: unknown[]) => toRoomAdmins(ME, ROOM, state, collator);
const ids = (people: readonly RoomPerson[]) =>
  people.map(({ userId }) => userId);

describe('toRoomAdmins', () => {
  it('lists admins, those in the room first, then by name', () => {
    const result = admins(
      member(TOM, 'Tom', 'leave'),
      member(ZOE, 'Zoe'),
      member(BOB, 'Bob'),
      member(ANNA, 'Anna'),
      powers({ users: { [TOM]: 100, [ZOE]: 100, [ANNA]: 100, [BOB]: 50 } }),
    );

    expect(ids(result.admins)).toEqual([ANNA, ZOE, TOM]);
    expect(result.admins.map((p) => p.isInRoom)).toEqual([true, true, false]);
    expect(ids(result.candidates)).toEqual([BOB]);
  });

  it('describes the room and its people', () => {
    const result = admins(
      event('m.room.name', { name: 'Lounge' }),
      event('m.room.canonical_alias', { alias: '#lounge:one.example' }),
      event(
        'm.room.member',
        { membership: 'join', displayname: 'Vik', avatar_url: 'mxc://two/v' },
        VIK,
      ),
      powers({ users: { [VIK]: 100, [TOM]: 100 } }),
    );

    expect(result).toMatchObject({
      roomId: ROOM,
      name: 'Lounge',
      alias: '#lounge:one.example',
    });
    expect(result.admins).toEqual([
      {
        userId: VIK,
        displayName: 'Vik',
        avatarMxc: 'mxc://two/v',
        isInRoom: true,
        isLocal: false,
      },
      {
        userId: TOM,
        displayName: null,
        avatarMxc: null,
        isInRoom: false,
        isLocal: true,
      },
    ]);
  });

  it('sorts candidates by name, and by ID when the names are the same', () => {
    const { candidates } = admins(
      member(ZOE, 'Bea'),
      member(TOM, 'adam'),
      member(BOB, 'Bea'),
    );

    expect(ids(candidates)).toEqual([TOM, BOB, ZOE]);
  });

  it('takes a name of only spaces for none', () => {
    const result = admins(
      event('m.room.name', { name: '  ' }),
      member(BOB, '   '),
    );

    expect(result.name).toBeNull();
    expect(result.candidates[0].displayName).toBeNull();
  });

  describe('power', () => {
    it('may be written as text', () => {
      const { admins: found } = admins(
        member(ANNA),
        member(BOB),
        powers({ users: { [ANNA]: '100', [BOB]: '50' } }),
      );

      expect(ids(found)).toEqual([ANNA]);
    });

    it.each([null, '', 'lots', 100.5, true, [100]])(
      'counts as missing when it is %j',
      (power) => {
        const result = admins(
          member(ANNA),
          powers({ users: { [ANNA]: power } }),
        );

        expect(ids(result.candidates)).toEqual([ANNA]);
      },
    );

    it('makes every member an admin by default rights, but nobody who left', () => {
      const result = admins(
        member(ANNA),
        member(BOB),
        member(TOM, undefined, 'leave'),
        powers({ users_default: 100 }),
      );

      expect(ids(result.admins)).toEqual([ANNA, BOB]);
      expect(result.candidates).toEqual([]);
    });
  });

  describe('creators', () => {
    it.each([
      ['the sender in version 11', { room_version: '11' }, TOM],
      [
        'the sender in version 11, whatever else it names',
        { room_version: '11', creator: ANNA },
        TOM,
      ],
      [
        'the sender in an unknown version',
        { room_version: 'x', creator: ANNA },
        TOM,
      ],
      ['the one it names in version 1', { creator: ANNA }, ANNA],
      [
        'the one it names in version 10',
        { room_version: '10', creator: ANNA },
        ANNA,
      ],
    ])(
      'without permissions, is the only admin: %s',
      (_case, content, admin) => {
        const result = admins(created(content), member(TOM), member(ANNA));

        expect(ids(result.admins)).toEqual([admin]);
        expect(result.handover).toMatchObject({
          kind: 'possible',
          by: { userId: admin },
        });
      },
    );

    const creators = (room_version: string) =>
      admins(
        created({ room_version, additional_creators: [ANNA, 5] }),
        member(TOM),
        member(ANNA),
        powers({ users: {} }),
      );

    it('are admins in version 12 without being named in the permissions', () => {
      expect(ids(creators('12').admins)).toEqual([ANNA, TOM]);
    });

    it('are not in version 11', () => {
      expect(creators('11').admins).toEqual([]);
    });
  });

  describe('candidates', () => {
    it.each(['invite', 'leave', 'ban', 'knock'])(
      'leave out somebody with the membership %s',
      (membership) => {
        expect(admins(member(BOB, 'Bob', membership)).candidates).toEqual([]);
      },
    );

    it('leave out people from other servers, a port included', () => {
      const withPort = '@eve:one.example:8448';
      const state = [member(BOB), member(VIK), member(withPort)];

      expect(ids(admins(...state).candidates)).toEqual([BOB]);
      expect(
        ids(
          toRoomAdmins('@me:one.example:8448', ROOM, state, collator)
            .candidates,
        ),
      ).toEqual([withPort]);
    });
  });

  describe('handover', () => {
    it('is possible through the local admin with the most power', () => {
      const { handover } = admins(
        member(ANNA),
        member(ZOE),
        member(VIK),
        powers({ users: { [ANNA]: 100, [ZOE]: 101, [VIK]: 200 } }),
      );

      expect(handover).toMatchObject({ kind: 'possible', by: { userId: ZOE } });
    });

    it('goes through a version 12 creator before someone with 100', () => {
      const { handover } = admins(
        created({ room_version: '12' }),
        member(ANNA),
        member(TOM),
        powers({ users: { [ANNA]: 100 } }),
      );

      expect(handover).toMatchObject({ kind: 'possible', by: { userId: TOM } });
    });

    it.each([
      ['the admin left', { users: { [TOM]: 100 } }],
      ['only a moderator is there', { users: { [ANNA]: 50 } }],
      [
        'that moderator may change permissions',
        { users: { [ANNA]: 50 }, events: { 'm.room.power_levels': 50 } },
      ],
      [
        'changing permissions needs more',
        { users: { [ANNA]: 100 }, events: { 'm.room.power_levels': 101 } },
      ],
      [
        'changing any state needs more',
        { users: { [ANNA]: 100 }, state_default: 101 },
      ],
      ['rights come only by default', { users_default: 100 }],
    ])('is up to nobody when %s', (_case, content) => {
      const { handover } = admins(
        member(TOM, 'Tom', 'leave'),
        member(ANNA),
        powers(content),
      );

      expect(handover).toEqual({ kind: 'nobody' });
    });

    it("names another server's admin who is in the room", () => {
      const { handover } = admins(
        member(TOM, 'Tom', 'leave'),
        member(ANNA),
        member(VIK, 'Vik'),
        powers({ users: { [TOM]: 100, [ANNA]: 50, [VIK]: 100 } }),
      );

      expect(handover).toMatchObject({
        kind: 'elsewhere',
        ask: { userId: VIK },
      });
    });
  });

  it.each(['', 'junk', 'junk:one.example', '@junk', '@junk:'])(
    "doesn't take %j for a person",
    (key) => {
      const result = admins(
        created({ room_version: '12', additional_creators: [key] }),
        member(key),
        powers({ users: { [key]: 100 } }),
      );

      expect(ids(result.admins)).toEqual([TOM]);
      expect(result.candidates).toEqual([]);
      expect(admins(member(key)).candidates).toEqual([]);
    },
  );

  it('skips events of an unexpected shape', () => {
    expect(
      admins(
        null,
        5,
        {},
        { type: 'm.room.member', state_key: BOB, content: null },
        { type: 'm.room.member', content: { membership: 'join' } },
        event('m.room.power_levels', { users: [100], events: 'none' }),
      ),
    ).toEqual({
      roomId: ROOM,
      name: null,
      alias: null,
      admins: [],
      candidates: [],
      handover: { kind: 'nobody' },
    });
  });
});
