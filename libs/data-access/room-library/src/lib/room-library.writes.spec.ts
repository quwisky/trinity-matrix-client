import { signal } from '@angular/core';
import { RoomEvent, RoomMemberEvent, MatrixError } from 'matrix-js-sdk';
import { ngMocks } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { InviteBlockedError, RoomLibraryService } from './room-library.service';
import { describe, expect, it, vi } from 'vitest';
import {
  asClient,
  fakeRoom,
  provideRooms,
  running,
  useProjectionCleanup,
  windowEnds,
} from './room-library.spec-harness';

useProjectionCleanup();

// Synapse's v12 defaults with the private_chat preset.
const SERVER_POWER_LEVELS = {
  ban: 50,
  events: {
    'm.room.name': 50,
    'm.room.power_levels': 100,
    'm.room.tombstone': 150,
  },
  events_default: 0,
  invite: 0,
  state_default: 50,
  users: {},
  users_default: 0,
};

// Write paths: createRoom / createDirectMessage / inviteUser. User lookup belongs to
// Identity rather than Room Library. The
// read model is driven by sync listeners (covered above), so these assert the SDK
// calls + the `m.direct` merge only.
describe('RoomLibraryService writes', () => {
  // `direct` seeds the `m.direct` account-data map; `joinedRooms` are the rooms a
  // DM-reuse lookup can resolve (with their membership).
  function setupWrites(opts?: {
    direct?: Record<string, string[]>;
    joinedRooms?: Record<string, string>; // roomId -> membership
  }) {
    const createRoom = vi.fn().mockResolvedValue({ room_id: '!new:hs' });
    const getStateEvent = vi.fn().mockResolvedValue(SERVER_POWER_LEVELS);
    const sendStateEvent = vi.fn().mockResolvedValue({ event_id: '$pl' });
    const invite = vi.fn().mockResolvedValue({});
    const setAccountData = vi.fn().mockResolvedValue({});
    const searchUserDirectory = vi.fn().mockResolvedValue({
      results: [
        { user_id: '@bob:hs', display_name: 'Bob', avatar_url: 'mxc://a/b' },
        { user_id: '@eve:hs' }, // no display name / avatar
      ],
    });
    const membershipById = opts?.joinedRooms ?? {};
    const getRoomIdForAlias = vi
      .fn()
      .mockResolvedValue({ room_id: '!aliased:hs' });
    const leave = vi.fn().mockResolvedValue({});
    const client = {
      getUserId: () => '@me:hs',
      getRooms: () => [],
      getRoom: (id: string) =>
        membershipById[id]
          ? { getMyMembership: () => membershipById[id] }
          : null,
      getAccountData: (type: string) =>
        type === 'm.direct'
          ? { getContent: () => opts?.direct ?? {} }
          : undefined,
      createRoom,
      getStateEvent,
      sendStateEvent,
      invite,
      setAccountData,
      searchUserDirectory,
      getRoomIdForAlias,
      leave,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix } = provideRooms(client);
    return {
      svc,
      matrix,
      client,
      createRoom,
      getStateEvent,
      sendStateEvent,
      invite,
      setAccountData,
      searchUserDirectory,
      getRoomIdForAlias,
      leave,
    };
  }

  it('resolveRoomId passes a room id through without a lookup', async () => {
    const { svc, getRoomIdForAlias } = setupWrites();
    expect(await firstValueFrom(svc.resolveRoomId('!r:hs'))).toBe('!r:hs');
    expect(getRoomIdForAlias).not.toHaveBeenCalled();
  });

  it('resolveRoomId looks up a room alias on the homeserver', async () => {
    const { svc, getRoomIdForAlias } = setupWrites();
    expect(await firstValueFrom(svc.resolveRoomId('#general:hs'))).toBe(
      '!aliased:hs',
    );
    expect(getRoomIdForAlias).toHaveBeenCalledWith('#general:hs');
  });

  it('createRoom creates an encrypted, invite-only room and resolves its id', async () => {
    const { svc, createRoom } = setupWrites();

    const id = await firstValueFrom(svc.createRoom({ name: '  general  ' }));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'general', // trimmed
        visibility: 'private',
        preset: 'private_chat',
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
  });

  it("opens a new room's calls to members, keeping the server's power levels", async () => {
    const { svc, createRoom, getStateEvent, sendStateEvent } = setupWrites();

    await firstValueFrom(svc.createRoom({ name: 'general' }));

    expect(createRoom.mock.calls[0][0]).not.toHaveProperty(
      'power_level_content_override',
    );
    await vi.waitFor(() =>
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!new:hs',
        'm.room.power_levels',
        {
          ...SERVER_POWER_LEVELS,
          events: {
            ...SERVER_POWER_LEVELS.events,
            'org.matrix.msc3401.call.member': 0,
          },
        },
        '',
      ),
    );
    expect(getStateEvent).toHaveBeenCalledWith(
      '!new:hs',
      'm.room.power_levels',
      '',
    );
    expect(SERVER_POWER_LEVELS.events).not.toHaveProperty(
      'org.matrix.msc3401.call.member',
    );
  });

  it.each(['read', 'write'])(
    'creates the room even when the power level %s fails',
    async (step) => {
      const { svc, getStateEvent, sendStateEvent } = setupWrites();
      (step === 'read' ? getStateEvent : sendStateEvent).mockRejectedValue(
        new Error('M_FORBIDDEN'),
      );

      await expect(
        firstValueFrom(svc.createRoom({ name: 'general' })),
      ).resolves.toBe('!new:hs');
      await new Promise((resolve) => setTimeout(resolve));
    },
  );

  it('merges into the synced power levels without changing them', async () => {
    const { svc, client, getStateEvent, sendStateEvent } = setupWrites();
    const synced = structuredClone(SERVER_POWER_LEVELS);
    Object.assign(client, {
      getRoom: (id: string) =>
        id === '!new:hs'
          ? {
              getLiveTimeline: () => ({
                getState: () => ({
                  getStateEvents: () => ({ getContent: () => synced }),
                }),
              }),
            }
          : null,
    });

    await firstValueFrom(svc.createRoom({ name: 'general' }));

    await vi.waitFor(() =>
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!new:hs',
        'm.room.power_levels',
        {
          ...SERVER_POWER_LEVELS,
          events: {
            ...SERVER_POWER_LEVELS.events,
            'org.matrix.msc3401.call.member': 0,
          },
        },
        '',
      ),
    );
    expect(getStateEvent).not.toHaveBeenCalled();
    expect(synced).toEqual(SERVER_POWER_LEVELS);
  });

  it('creates the room even when reading power levels throws at once', async () => {
    const { svc, getStateEvent } = setupWrites();
    getStateEvent.mockImplementation(() => {
      throw new Error('not ready');
    });

    await expect(
      firstValueFrom(svc.createRoom({ name: 'general' })),
    ).resolves.toBe('!new:hs');
  });

  it('leaves power levels that already let members join calls', async () => {
    const { svc, getStateEvent, sendStateEvent } = setupWrites();
    getStateEvent.mockResolvedValue({
      ...SERVER_POWER_LEVELS,
      events: { 'org.matrix.msc3401.call.member': 0 },
    });

    await firstValueFrom(svc.createRoom({ name: 'general' }));
    await vi.waitFor(() => expect(getStateEvent).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));

    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('leave is cold and leaves the room on subscribe', async () => {
    const { svc, leave } = setupWrites();

    const action = svc.leave('!r:hs');
    expect(leave).not.toHaveBeenCalled(); // cold — nothing until subscribed

    await firstValueFrom(action);
    expect(leave).toHaveBeenCalledWith('!r:hs');
  });

  it('leave surfaces a homeserver failure to the subscriber', async () => {
    const { svc, leave } = setupWrites();
    leave.mockRejectedValue(new Error('M_FORBIDDEN'));

    await expect(firstValueFrom(svc.leave('!r:hs'))).rejects.toThrow(
      'M_FORBIDDEN',
    );
  });

  it('createDirectMessage creates an encrypted DM and records it in m.direct', async () => {
    const { svc, createRoom, setAccountData } = setupWrites();

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        is_direct: true,
        invite: ['@bob:hs'],
        preset: 'trusted_private_chat',
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
    // The new room is merged into m.direct under the invitee.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@bob:hs': ['!new:hs'],
    });
  });

  it('createDirectMessage reuses a joined DM and writes nothing', async () => {
    const { svc, createRoom, setAccountData } = setupWrites({
      direct: { '@bob:hs': ['!existing:hs'] },
      joinedRooms: { '!existing:hs': 'join' },
    });

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!existing:hs');
    expect(createRoom).not.toHaveBeenCalled();
    expect(setAccountData).not.toHaveBeenCalled();
  });

  it('createDirectMessage ignores a left DM and creates + appends a new one', async () => {
    const { svc, createRoom, setAccountData } = setupWrites({
      direct: { '@bob:hs': ['!left:hs'] },
      joinedRooms: { '!left:hs': 'leave' },
    });

    const id = await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    expect(id).toBe('!new:hs');
    expect(createRoom).toHaveBeenCalled();
    // The new room is appended; the stale (left) id is preserved in the map.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@bob:hs': ['!left:hs', '!new:hs'],
    });
  });

  it('createDirectMessage merges against m.direct re-read after createRoom (no lost update)', async () => {
    // m.direct starts empty; a concurrent device records a DM with someone else
    // *while* createRoom is in flight. Because the write re-reads the freshest
    // map (not a pre-createRoom snapshot), that entry must survive the PUT.
    const directMap: Record<string, string[]> = {};
    const setAccountData = vi.fn().mockResolvedValue({});
    const createRoom = vi.fn().mockImplementation(async () => {
      directMap['@carol:hs'] = ['!carol-dm:hs']; // arrives mid-flight via sync
      return { room_id: '!new:hs' };
    });
    const client = {
      getRooms: () => [],
      getRoom: () => null,
      getAccountData: (type: string) =>
        type === 'm.direct' ? { getContent: () => directMap } : undefined,
      createRoom,
      setAccountData,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);

    await firstValueFrom(svc.createDirectMessage('@bob:hs'));

    // The PUT keeps the concurrent entry and adds the new DM — nothing clobbered.
    expect(setAccountData).toHaveBeenCalledWith('m.direct', {
      '@carol:hs': ['!carol-dm:hs'],
      '@bob:hs': ['!new:hs'],
    });
  });

  it('createDirectMessage rejects an invalid user id without creating', async () => {
    const { svc, createRoom } = setupWrites();

    await expect(
      firstValueFrom(svc.createDirectMessage('not-a-mxid')),
    ).rejects.toThrow();
    expect(createRoom).not.toHaveBeenCalled();
  });

  it('inviteUser invites the user to the room (works for spaces too)', async () => {
    const { svc, invite } = setupWrites();

    await firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs'));

    expect(invite).toHaveBeenCalledWith('!r:hs', '@bob:hs');
  });

  describe('inviteHistory', () => {
    const roomWith = (encrypted: boolean, visibility: string) => ({
      hasEncryptionStateEvent: () => encrypted,
      getHistoryVisibility: () => visibility,
    });

    it.each([
      ['shared', 'shared'],
      ['world_readable', 'shared'],
      ['invited', 'from-invite'],
      ['joined', 'from-join'],
    ] as const)(
      'maps an encrypted room with %s visibility to %s',
      (visibility, expected) => {
        const { svc, client } = setupWrites();
        client.getRoom = (() => roomWith(true, visibility)) as never;

        expect(svc.inviteHistory('!r:hs')).toBe(expected);
      },
    );

    it('is null for an unencrypted or unknown room', () => {
      const { svc, client } = setupWrites();
      client.getRoom = (() => roomWith(false, 'shared')) as never;
      expect(svc.inviteHistory('!r:hs')).toBeNull();

      client.getRoom = (() => null) as never;
      expect(svc.inviteHistory('!r:hs')).toBeNull();
    });

    it('reads the exact account of a governance key', () => {
      const { svc, matrix } = setupWrites();
      const room = vi.fn(() => roomWith(true, 'joined'));
      ngMocks.stubMember(matrix, 'clientFor', (accountId: string) =>
        accountId === '@other:hs' ? asClient({ getRoom: room }) : null,
      );

      expect(
        svc.inviteHistory({ accountId: '@other:hs', roomId: '!r:hs' }),
      ).toBe('from-join');
      expect(room).toHaveBeenCalledWith('!r:hs');
    });
  });

  it('inviteUser keeps an exact Space invite on the opening Account', async () => {
    const { svc, matrix, client, invite } = setupWrites();
    const otherInvite = vi.fn().mockResolvedValue({});
    ngMocks.stubMember(matrix, 'instance', {
      getUserId: () => '@other:hs',
      invite: otherInvite,
    } as never);
    ngMocks.stubMember(matrix, 'clientFor', (accountId: string) =>
      accountId === '@me:hs' ? asClient(client) : null,
    );

    await firstValueFrom(
      svc.inviteUser({ accountId: '@me:hs', roomId: '!space:hs' }, '@bob:hs'),
    );

    expect(invite).toHaveBeenCalledWith('!space:hs', '@bob:hs');
    expect(otherInvite).not.toHaveBeenCalled();
  });

  it.each(['M_INVITE_BLOCKED', 'ORG.MATRIX.MSC4155.INVITE_BLOCKED'])(
    'inviteUser reports %s as the invitee not accepting invites',
    async (errcode) => {
      const { svc, invite } = setupWrites();
      invite.mockRejectedValue(
        new MatrixError({ errcode, error: 'blocked' }, 403),
      );

      await expect(
        firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs')),
      ).rejects.toEqual(new InviteBlockedError('@bob:hs'));
    },
  );

  it('inviteUser passes other failures through unchanged', async () => {
    const { svc, invite } = setupWrites();
    const forbidden = new MatrixError(
      { errcode: 'M_FORBIDDEN', error: 'no' },
      403,
    );
    invite.mockRejectedValue(forbidden);

    await expect(
      firstValueFrom(svc.inviteUser('!r:hs', '@bob:hs')),
    ).rejects.toBe(forbidden);
  });

  it('inviteUser rejects an invalid user id without calling invite', async () => {
    const { svc, invite } = setupWrites();

    await expect(
      firstValueFrom(svc.inviteUser('!r:hs', '@bob')),
    ).rejects.toThrow();
    expect(invite).not.toHaveBeenCalled();
  });
});

// directRoomIds flattens the `m.direct` account-data map on each sync refresh so the
// read model can tag joined DMs without re-reading account data.
describe('RoomLibraryService directRoomIds', () => {
  function setup(
    direct: Record<string, string[]> | undefined,
  ): RoomLibraryService {
    const client = {
      getRooms: () => [],
      getAccountData: (type: string) =>
        type === 'm.direct' ? { getContent: () => direct ?? {} } : undefined,
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    return svc;
  }

  it('flattens every DM room id from m.direct', () => {
    const svc = setup({
      '@bob:hs': ['!dm1:hs'],
      '@eve:hs': ['!dm2:hs', '!dm3:hs'],
    });

    expect([...svc.directRoomIds()].sort()).toEqual([
      '!dm1:hs',
      '!dm2:hs',
      '!dm3:hs',
    ]);
  });

  it('yields an empty set when m.direct is empty', () => {
    expect(setup({}).directRoomIds().size).toBe(0);
  });
});

// setFavourite writes/clears the `m.favourite` room tag; the read model refreshes
// once the write resolves. A remote favourite change (another device) arrives as a
// RoomEvent.Tags on the client and is coalesced into a refresh like any other listener.
describe('RoomLibraryService setFavourite', () => {
  function setup(initialFavourite: boolean) {
    let currentRooms = [
      fakeRoom({
        roomId: '!a:hs',
        name: 'general',
        favourite: initialFavourite,
      }),
    ];
    const setRoomTag = vi.fn().mockResolvedValue({});
    const deleteRoomTag = vi.fn().mockResolvedValue({});
    const handlers = new Map<string, () => void>();
    const client = {
      getRooms: () => currentRooms,
      setRoomTag,
      deleteRoomTag,
      on: (event: string, cb: () => void) => handlers.set(event, cb),
      off: vi.fn(),
    };
    const { svc } = provideRooms(client);
    running.push(svc.runProjection().subscribe());
    return {
      svc,
      setRoomTag,
      deleteRoomTag,
      handlers,
      setRooms: (rooms: ReturnType<typeof fakeRoom>[]) => {
        currentRooms = rooms;
      },
    };
  }

  it('favouriting a room writes the m.favourite tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(false);
    // The real server would now report the tag on the next read; simulate that
    // so the post-write refresh picks up the change.
    setRooms([fakeRoom({ roomId: '!a:hs', name: 'general', favourite: true })]);

    const command = svc.setFavourite('!a:hs', true);
    expect(setRoomTag).not.toHaveBeenCalled();

    await firstValueFrom(command);

    expect(setRoomTag).toHaveBeenCalledWith('!a:hs', 'm.favourite', {});
    expect(deleteRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].favourite).toBe(true);
  });

  it('unfavouriting a room deletes the m.favourite tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(true);
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', favourite: false }),
    ]);

    await firstValueFrom(svc.setFavourite('!a:hs', false));

    expect(deleteRoomTag).toHaveBeenCalledWith('!a:hs', 'm.favourite');
    expect(setRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].favourite).toBe(false);
  });

  it('demoting a room writes the m.lowpriority tag and refreshes on resolve', async () => {
    const { svc, setRoomTag, deleteRoomTag, setRooms } = setup(false);
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: true }),
    ]);

    await firstValueFrom(svc.setLowPriority('!a:hs', true));

    expect(setRoomTag).toHaveBeenCalledWith('!a:hs', 'm.lowpriority', {});
    expect(deleteRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].lowPriority).toBe(true);
  });

  it('restoring a room deletes the m.lowpriority tag and refreshes on resolve', async () => {
    vi.useFakeTimers();
    const { svc, setRoomTag, deleteRoomTag, setRooms, handlers } = setup(false);

    // Get the projection to actually HOLD `true` first. Seeding the post-restore state and
    // then asserting `false` — which is what this test used to do — cannot fail: false is
    // also the value before the call, so it passed whether or not `refresh()` ever ran.
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: true }),
    ]);
    handlers.get(RoomEvent.Tags)?.();
    await windowEnds();
    expect(svc.rooms()[0].lowPriority).toBe(true);

    // Now the tag is gone server-side, and only the post-write refresh can pick that up.
    setRooms([
      fakeRoom({ roomId: '!a:hs', name: 'general', lowPriority: false }),
    ]);
    await firstValueFrom(svc.setLowPriority('!a:hs', false));

    expect(deleteRoomTag).toHaveBeenCalledWith('!a:hs', 'm.lowpriority');
    expect(setRoomTag).not.toHaveBeenCalled();
    expect(svc.rooms()[0].lowPriority).toBe(false);
  });

  it('rebuilds the list on a RoomEvent.Tags (remote favourite change from another device)', async () => {
    vi.useFakeTimers();
    const { svc, handlers, setRooms } = setup(false);
    expect(svc.rooms()[0].favourite).toBe(false);

    setRooms([fakeRoom({ roomId: '!a:hs', name: 'general', favourite: true })]);
    handlers.get(RoomEvent.Tags)?.();
    await windowEnds();

    expect(svc.rooms()[0].favourite).toBe(true);
  });
});

// Member projection coverage moved to RoomMembersService with Room Administration.

// In the mixed-account view a sidebar row can belong to a signed-in account that ISN'T
// active. Every mutating action therefore takes an optional owning-account id and must act
// on THAT account's client — running them on the active one silently no-ops at best and, for
// leave(), makes the wrong account leave a room.
describe('RoomLibraryService per-account actions', () => {
  function setup() {
    const activeClient = {
      getRoom: vi.fn(() => null),
      leave: vi.fn().mockResolvedValue({}),
      setRoomTag: vi.fn().mockResolvedValue({}),
      deleteRoomTag: vi.fn().mockResolvedValue({}),
      getRooms: () => [],
      on: vi.fn(),
      off: vi.fn(),
    };
    // markRead walks the live timeline for the newest confirmed event, so the owning
    // account's room needs one.
    const latest = { getId: () => '$latest', status: null };
    const ownerRoom = {
      ...fakeRoom({
        roomId: '!r:hs',
        name: 'general',
        favourite: true,
        lowPriority: true,
      }),
      getLiveTimeline: () => ({
        getEvents: () => [latest],
        getState: () => undefined,
      }),
    };
    const ownerClient = {
      getRoom: vi.fn((roomId: string) =>
        roomId === '!r:hs' ? ownerRoom : null,
      ),
      leave: vi.fn().mockResolvedValue({}),
      setRoomTag: vi.fn().mockResolvedValue({}),
      deleteRoomTag: vi.fn().mockResolvedValue({}),
      sendReadReceipt: vi.fn().mockResolvedValue({}),
      setRoomReadMarkers: vi.fn().mockResolvedValue({}),
      getRooms: () => [ownerRoom],
      on: vi.fn(),
      off: vi.fn(),
    };
    const { svc, matrix } = provideRooms(activeClient);
    ngMocks.stubMember(
      matrix,
      'clientFor',
      vi.fn((id: string) =>
        id === '@owner:hs' ? asClient(ownerClient) : null,
      ),
    );
    return { svc, activeClient, ownerClient };
  }

  it('leaves on the owning account, not the active one', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.leave('!r:hs', '@owner:hs'));

    expect(ownerClient.leave).toHaveBeenCalledWith('!r:hs');
    expect(activeClient.leave).not.toHaveBeenCalled();
  });

  it('reads organisation tags from the exact joined Account', () => {
    const { svc, activeClient, ownerClient } = setup();

    expect(svc.organisationFor('@owner:hs', '!r:hs')).toEqual({
      favourite: true,
      lowPriority: true,
    });
    expect(ownerClient.getRoom).toHaveBeenCalledWith('!r:hs');
    expect(activeClient.getRoom).not.toHaveBeenCalled();
    expect(svc.organisationFor('@gone:hs', '!r:hs')).toBeNull();
  });

  it('still leaves on the active account when no owner is given', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.leave('!r:hs'));

    expect(activeClient.leave).toHaveBeenCalledWith('!r:hs');
    expect(ownerClient.leave).not.toHaveBeenCalled();
  });

  it('favourites on the owning account', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.setFavourite('!r:hs', true, '@owner:hs'));

    expect(ownerClient.setRoomTag).toHaveBeenCalledWith(
      '!r:hs',
      'm.favourite',
      {},
    );
    expect(activeClient.setRoomTag).not.toHaveBeenCalled();
  });

  it('acks the read receipt on the owning account', async () => {
    const { svc, activeClient, ownerClient } = setup();

    await firstValueFrom(svc.markRead('!r:hs', '@owner:hs'));

    expect(ownerClient.setRoomReadMarkers).toHaveBeenCalledWith(
      '!r:hs',
      '$latest',
    );
    expect(ownerClient.sendReadReceipt).toHaveBeenCalled();
    expect(activeClient.getRoom).not.toHaveBeenCalled();
  });

  // clientFor() is null for an account that has signed out or hasn't started yet. A
  // destructive action must fail loudly rather than fall through to the active client.
  it('errors rather than falling back when the owning account has no client', async () => {
    const { svc, activeClient } = setup();

    await expect(
      firstValueFrom(svc.leave('!r:hs', '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    await expect(
      firstValueFrom(svc.markRead('!r:hs', '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    expect(activeClient.leave).not.toHaveBeenCalled();
  });

  it('errors when favouriting on an account with no client', async () => {
    const { svc, activeClient } = setup();

    await expect(
      firstValueFrom(svc.setFavourite('!r:hs', true, '@gone:hs')),
    ).rejects.toThrow('Not signed in.');
    expect(activeClient.setRoomTag).not.toHaveBeenCalled();
  });

  it('answers exact selection availability without exposing an account client', () => {
    const { svc } = setup();

    expect(svc.selectionAvailability('@owner:hs', '!r:hs')).toBe('available');
    expect(svc.selectionAvailability('@owner:hs', '!missing:hs')).toBe(
      'unconfirmed',
    );
    expect(svc.selectionAvailability('@gone:hs', '!r:hs')).toBe('unavailable');
    expect(svc.selectionAvailability('@owner:hs', '#room:hs')).toBe(
      'unavailable',
    );
  });
});

describe('RoomLibraryService typing, per room', () => {
  /** A room whose members report a typing state, plus the client that owns it. */
  function setupTyping() {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const members: Record<
      string,
      { userId: string; name: string; typing: boolean }[]
    > = {
      '!a:hs': [
        { userId: '@alice:hs', name: 'Alice', typing: false },
        { userId: '@me:hs', name: 'Me', typing: false },
      ],
      '!b:hs': [{ userId: '@bob:hs', name: 'Bob', typing: false }],
    };
    const rooms = [
      fakeRoom({ roomId: '!a:hs', name: 'A' }),
      fakeRoom({ roomId: '!b:hs', name: 'B' }),
    ];
    const client = {
      baseUrl: 'https://hs.example',
      getRooms: () => rooms,
      getUserId: () => '@me:hs',
      getRoom: (roomId: string) =>
        members[roomId]
          ? {
              getMembers: () => members[roomId],
              getMember: (userId: string) =>
                members[roomId].find((m) => m.userId === userId) ?? null,
            }
          : null,
      on: (event: string, handler: (...args: unknown[]) => void) => {
        handlers.set(event, handler);
      },
      off: (event: string) => {
        handlers.delete(event);
      },
    };
    const { svc, matrix } = provideRooms(client);
    // Self-exclusion spans EVERY signed-in account, not just the active one, so the stub
    // has to name them — a bare provideRooms leaves accountIds empty and the local user
    // announces themselves.
    ngMocks.stubMember(matrix, 'accountIds', signal(['@me:hs']).asReadonly());
    const lifetime = svc.runProjection().subscribe();
    running.push(lifetime);

    /**
     * Flip a member's typing flag and fire the event the SDK would.
     *
     * The event carries `user_ids` — the room's WHOLE typing set — because that is what
     * `m.typing` is and what the service reads. A fake that omitted it would make the
     * service look broken while the real one worked, and vice versa.
     */
    const fire = (roomId: string, userId: string, typing: boolean) => {
      const member = members[roomId].find((m) => m.userId === userId);
      if (member) {
        member.typing = typing;
      }
      const user_ids = members[roomId]
        .filter((m) => m.typing)
        .map((m) => m.userId);
      handlers.get(RoomMemberEvent.Typing)?.(
        { getContent: () => ({ user_ids }) },
        { roomId, userId },
      );
    };

    return { svc, matrix, handlers, fire, members, lifetime };
  }

  it('projects a room typing set, excluding the local user', async () => {
    const { svc, fire } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    // Self must never appear: "You are typing" on your own room is the failure.
    fire('!a:hs', '@me:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);
  });

  it('excludes every signed-in account, not just the active one', async () => {
    // A room both accounts are joined to renders as ONE row, so filtering only the active
    // mxid let the user's own other account announce itself on their own room.
    const { svc, matrix, fire, members } = setupTyping();
    ngMocks.stubMember(
      matrix,
      'accountIds',
      signal(['@me:hs', '@other:hs']).asReadonly(),
    );
    members['!a:hs'].push({
      userId: '@other:hs',
      name: 'Other Me',
      typing: false,
    });

    fire('!a:hs', '@other:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toBeUndefined();

    // …and a genuine stranger still comes through, so the filter is not just off.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);
  });

  it('drops a room typing set when we leave the room', async () => {
    // A left room stops syncing, so its members never emit the "stopped" transition. The
    // key would survive the session and reappear on rejoin — frozen, because an unchanged
    // set writes nothing.
    const { svc, handlers, fire } = setupTyping();
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    handlers.get(RoomEvent.MyMembership)?.({ roomId: '!a:hs' }, 'leave');
    await Promise.resolve();

    expect(svc.typingByRoom()['!a:hs']).toBeUndefined();
  });

  it('keys each room separately and drops a room that goes quiet', async () => {
    const { svc, fire } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    fire('!b:hs', '@bob:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).toEqual({
      '!a:hs': ['Alice'],
      '!b:hs': ['Bob'],
    });

    fire('!a:hs', '@alice:hs', false);
    await Promise.resolve();
    expect(svc.typingByRoom()).toEqual({ '!b:hs': ['Bob'] });
  });

  it('writes nothing when a room typing set is unchanged', async () => {
    const { svc, fire } = setupTyping();

    // Positive control FIRST: without it the identity check below passes when the
    // listener was never registered at all, comparing undefined to undefined.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    const first = svc.typingByRoom();
    expect(first['!a:hs']).toEqual(['Alice']);

    // A repeat EDU with the same set. Coalesced, so the flush is what makes this a
    // real negative rather than a vacuous one.
    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).toBe(first);

    // …and it still CAN change, or the assertion above is satisfied by a dead writer.
    fire('!b:hs', '@bob:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()).not.toBe(first);
  });

  it('detaches the listener and clears the map on teardown', async () => {
    const { svc, handlers, fire, lifetime } = setupTyping();

    fire('!a:hs', '@alice:hs', true);
    await Promise.resolve();
    expect(svc.typingByRoom()['!a:hs']).toEqual(['Alice']);

    lifetime.unsubscribe();
    await Promise.resolve();

    // Both halves matter. A stale line naming the OUTGOING account's typists is the
    // bug the surrounding `reset` comments exist to prevent.
    expect(handlers.has(RoomMemberEvent.Typing)).toBe(false);
    expect(svc.typingByRoom()).toEqual({});
  });
});
