import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import {
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  KnownMembership,
  MatrixEvent,
} from 'matrix-js-sdk';
import { describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { UnsupportedPhotoError } from '@trinity/data-access/media';
import { liveConsumers } from '@trinity/testing';
import { RoomActionPermissionsService } from './room-action-permissions.service';
import { RoomOwnProfileService } from './room-own-profile.service';
import { KNOCK_RESTRICTED, RoomSettingsService } from './room-settings.service';

function setup(
  opts: {
    may?: (type: string) => boolean;
    noRoom?: boolean;
    signedOut?: boolean;
    joinRule?: string;
    allow?: unknown;
    version?: string;
    historyVisibility?: string;
    guestAccess?: string;
    name?: string;
    topic?: string;
    avatarUrl?: string;
    tombstone?: string;
    bridgeEvents?: readonly MatrixEvent[];
    events?: Map<string, Map<string, MatrixEvent>>;
    stateEncrypted?: boolean;
    storeEncrypted?: boolean;
    ownMember?: Record<string, unknown>;
    accountProfile?: { displayname?: string; avatar_url?: string };
    store?: () => Promise<boolean>;
  } = {},
) {
  const setRoomName = vi.fn().mockResolvedValue({});
  const setRoomTopic = vi.fn().mockResolvedValue({});
  const uploadContent = vi.fn().mockResolvedValue({ content_uri: 'mxc://a/b' });
  const sendStateEvent = vi.fn().mockResolvedValue({});
  const getProfileInfo = vi.fn(() =>
    Promise.resolve(opts.accountProfile ?? {}),
  );
  const stateListeners = new Set<
    (event?: { getRoomId(): string | null }, state?: { roomId: string }) => void
  >();
  const syncListeners = new Set<
    (event?: { getRoomId(): string | null }, state?: { roomId: string }) => void
  >();
  const accountIds = signal<readonly string[]>(
    opts.signedOut ? [] : ['@me:hs'],
  );
  const activeUserId = signal<string | null>(opts.signedOut ? null : '@me:hs');
  const stateFor = (type: string, stateKey: string) => {
    if (type === 'm.room.member') {
      return stateKey === '@me:hs' && opts.ownMember
        ? { getContent: () => opts.ownMember }
        : null;
    }
    if (type === 'm.room.join_rules' && opts.joinRule !== undefined) {
      return {
        getContent: () => ({ join_rule: opts.joinRule, allow: opts.allow }),
      };
    }
    if (type === 'm.room.name' && opts.name !== undefined) {
      return { getContent: () => ({ name: opts.name }) };
    }
    if (type === 'm.room.topic' && opts.topic !== undefined) {
      return { getContent: () => ({ topic: opts.topic }) };
    }
    if (type === 'm.room.avatar' && opts.avatarUrl !== undefined) {
      return { getContent: () => ({ url: opts.avatarUrl }) };
    }
    if (
      type === 'm.room.history_visibility' &&
      opts.historyVisibility !== undefined
    ) {
      return {
        getContent: () => ({ history_visibility: opts.historyVisibility }),
      };
    }
    if (type === 'm.room.guest_access' && opts.guestAccess !== undefined) {
      return { getContent: () => ({ guest_access: opts.guestAccess }) };
    }
    if (type === 'm.room.tombstone' && opts.tombstone !== undefined) {
      return { getContent: () => ({ replacement_room: opts.tombstone }) };
    }
    return null;
  };
  const room = opts.noRoom
    ? null
    : {
        roomId: '!r:hs',
        getVersion: () => opts.version ?? '10',
        getMyMembership: () => KnownMembership.Join,
        hasEncryptionStateEvent: () => opts.stateEncrypted ?? true,
        // The service reads room state via the live timeline (liveRoomState()),
        // which is what the SDK's deprecated `currentState` aliased.
        getLiveTimeline: () => ({
          getState: () => ({
            maySendStateEvent: (type: string) =>
              opts.may ? opts.may(type) : true,
            getStateEvents: (type: string, stateKey?: string) =>
              stateKey === undefined
                ? (opts.bridgeEvents ?? []).filter(
                    (event) => event.getType() === type,
                  )
                : stateFor(type, stateKey),
            events: opts.events ?? new Map(),
          }),
        }),
      };
  const instance = {
    setRoomName,
    setRoomTopic,
    uploadContent,
    sendStateEvent,
    getProfileInfo,
    getRoom: () => room,
    getUserId: () => '@me:hs',
    getSafeUserId: () => '@me:hs',
    getCrypto: () => ({
      isEncryptionEnabledInRoom:
        opts.store ?? (() => Promise.resolve(opts.storeEncrypted ?? false)),
    }),
    on: vi.fn(
      (
        event: string,
        listener: (
          event?: { getRoomId(): string | null },
          state?: { roomId: string },
        ) => void,
      ) => {
        if (event === 'RoomState.events') stateListeners.add(listener);
        if (event === 'sync') syncListeners.add(listener);
      },
    ),
    off: vi.fn(
      (
        event: string,
        listener: (
          event?: { getRoomId(): string | null },
          state?: { roomId: string },
        ) => void,
      ) => {
        if (event === 'RoomState.events') stateListeners.delete(listener);
        if (event === 'sync') syncListeners.delete(listener);
      },
    ),
  };
  const permissionFor = (type: string) => ({
    available:
      !opts.signedOut && !opts.noRoom && (opts.may ? opts.may(type) : true),
    reasonKey:
      opts.signedOut || opts.noRoom || (opts.may && !opts.may(type))
        ? ('roomPermission.name' as const)
        : null,
  });
  const clientFor = vi.fn((accountId: string) =>
    accountIds().includes(accountId) ? (instance as never) : null,
  );
  TestBed.configureTestingModule({
    providers: [
      RoomSettingsService,
      MockProvider(MatrixClientService, {
        isInitialized: !opts.signedOut,
        instance: instance as never,
        accountIds: accountIds.asReadonly(),
        activeUserId: activeUserId.asReadonly(),
        clientFor,
      }),
      MockProvider(RoomActionPermissionsService, {
        settings: () => ({
          name: permissionFor('m.room.name'),
          topic: permissionFor('m.room.topic'),
          avatar: permissionFor('m.room.avatar'),
          joinRule: permissionFor('m.room.join_rules'),
          history: permissionFor('m.room.history_visibility'),
          guestAccess: permissionFor('m.room.guest_access'),
          serverAcl: permissionFor('m.room.server_acl'),
          aliases: permissionFor('m.room.canonical_alias'),
          upgrade: permissionFor('m.room.tombstone'),
          encryption: permissionFor('m.room.encryption'),
          directory: permissionFor('m.room.canonical_alias'),
          imagePack: permissionFor('m.room.image_pack'),
          permissions: permissionFor('m.room.power_levels'),
        }),
        settingsFor: () => ({
          name: permissionFor('m.room.name'),
          topic: permissionFor('m.room.topic'),
          avatar: permissionFor('m.room.avatar'),
          joinRule: permissionFor('m.room.join_rules'),
          history: permissionFor('m.room.history_visibility'),
          guestAccess: permissionFor('m.room.guest_access'),
          serverAcl: permissionFor('m.room.server_acl'),
          aliases: permissionFor('m.room.canonical_alias'),
          upgrade: permissionFor('m.room.tombstone'),
          encryption: permissionFor('m.room.encryption'),
          directory: permissionFor('m.room.canonical_alias'),
          imagePack: permissionFor('m.room.image_pack'),
          permissions: permissionFor('m.room.power_levels'),
        }),
        assert: (permission: { available: boolean }) => {
          if (!permission.available) throw new Error('Not allowed.');
        },
      }),
    ],
  });
  return {
    svc: TestBed.inject(RoomSettingsService),
    ownProfile: TestBed.inject(RoomOwnProfileService),
    setRoomName,
    setRoomTopic,
    uploadContent,
    sendStateEvent,
    getProfileInfo,
    accountIds,
    activeUserId,
    clientFor,
    setIdentity: (name: string, topic: string) => {
      opts.name = name;
      opts.topic = topic;
    },
    emitState: () => {
      for (const listener of stateListeners) {
        // Live RoomState events can omit the room id on the MatrixEvent while the
        // accompanying RoomState still names it.
        listener({ getRoomId: () => null }, { roomId: '!r:hs' });
      }
      for (const listener of syncListeners) listener();
    },
  };
}

describe('RoomSettingsService', () => {
  it('does not leave watchers behind for each closed settings view', () => {
    const { svc, accountIds, activeUserId } = setup();
    for (let index = 0; index < 3; index += 1) {
      const subscription = svc
        .observe({ accountId: '@me:hs', roomId: '!r:hs' })
        .subscribe();
      TestBed.tick();
      subscription.unsubscribe();
    }

    expect(liveConsumers(accountIds)).toBe(1);
    expect(liveConsumers(activeUserId)).toBe(1);
  });

  it('setName is cold and renames the room (trimmed) on subscribe', async () => {
    const { svc, setRoomName } = setup();

    const action = svc.setName('!r:hs', '  New Name  ');
    expect(setRoomName).not.toHaveBeenCalled(); // cold

    await firstValueFrom(action);
    expect(setRoomName).toHaveBeenCalledWith('!r:hs', 'New Name');
  });

  it('setTopic is cold and sets the topic (trimmed) on subscribe', async () => {
    const { svc, setRoomTopic } = setup();

    await firstValueFrom(svc.setTopic('!r:hs', '  hello  '));
    expect(setRoomTopic).toHaveBeenCalledWith('!r:hs', 'hello');
  });

  it('rechecks the live state permission before a write', async () => {
    const { svc, setRoomName } = setup({
      may: (type) => type !== 'm.room.name',
    });

    await expect(firstValueFrom(svc.setName('!r:hs', 'Nope'))).rejects.toThrow(
      'Not allowed',
    );
    expect(setRoomName).not.toHaveBeenCalled();
  });

  it('setAvatar uploads the file then writes m.room.avatar', async () => {
    const { svc, uploadContent, sendStateEvent } = setup();
    const file = new File(['x'], 'photo.png', { type: 'image/png' });

    await firstValueFrom(svc.setAvatar('!r:hs', file));

    expect(uploadContent).toHaveBeenCalledWith(file, expect.any(Object));
    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.avatar',
      { url: 'mxc://a/b' },
      '',
    );
  });

  it('setAvatar keeps the old photo when the picked file cannot be one', async () => {
    const { svc, sendStateEvent } = setup();
    const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });

    await expect(
      firstValueFrom(svc.setAvatar('!r:hs', file)),
    ).rejects.toBeInstanceOf(UnsupportedPhotoError);
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('setAvatar uploads a photo without its comment metadata', async () => {
    const { svc, uploadContent } = setup();
    const comment = Array.from('Shot at home', (c) => c.charCodeAt(0));
    // SOI, a COM segment, a one-component scan with two bytes of data, EOI.
    const jpeg = Uint8Array.of(
      0xff,
      0xd8,
      0xff,
      0xfe,
      0x00,
      comment.length + 2,
      ...comment,
      0xff,
      0xda,
      0x00,
      0x08,
      0x01,
      0x01,
      0x00,
      0x00,
      0x3f,
      0x00,
      0x12,
      0x34,
      0xff,
      0xd9,
    );
    const photo = new File([jpeg], 'PXL_20261224_153012345.jpg', {
      type: 'image/jpeg',
    });

    await firstValueFrom(svc.setAvatar('!r:hs', photo));

    const [body, opts] = uploadContent.mock.calls[0] as [File, unknown];
    expect(body).not.toBe(photo);
    expect(opts).toEqual({ name: 'photo.jpg', type: 'image/jpeg' });
    expect(Array.from(new Uint8Array(await body.arrayBuffer()))).toEqual([
      0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
      0x12, 0x34, 0xff, 0xd9,
    ]);
  });

  describe('own profile in one room', () => {
    const target = { accountId: '@me:hs', roomId: '!r:hs' };
    const ownMember = {
      membership: 'join',
      displayname: 'Ada',
      avatar_url: 'mxc://hs/ada',
      is_direct: true,
      'org.example.custom': { kept: true },
    };

    it('changes only the name and keeps every other member-event key', async () => {
      const { ownProfile, sendStateEvent, uploadContent } = setup({
        ownMember,
      });

      const action = ownProfile.setOwnRoomProfile(target, {
        displayName: '  Countess  ',
      });
      expect(sendStateEvent).not.toHaveBeenCalled(); // cold

      await firstValueFrom(action);
      expect(uploadContent).not.toHaveBeenCalled();
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!r:hs',
        'm.room.member',
        { ...ownMember, displayname: 'Countess' },
        '@me:hs',
      );
    });

    it('uploads a new picture and changes only the avatar', async () => {
      const { ownProfile, sendStateEvent, uploadContent } = setup({
        ownMember,
      });
      const file = new File(['x'], 'me.png', { type: 'image/png' });

      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { avatar: file }),
      );

      expect(uploadContent).toHaveBeenCalledWith(file, expect.any(Object));
      expect(sendStateEvent).toHaveBeenCalledWith(
        '!r:hs',
        'm.room.member',
        { ...ownMember, avatar_url: 'mxc://a/b' },
        '@me:hs',
      );
    });

    it('removes the name key for an empty name', async () => {
      const { ownProfile, sendStateEvent } = setup({ ownMember });

      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { displayName: ' ' }),
      );

      const content = sendStateEvent.mock.calls[0][2] as object;
      expect(content).not.toHaveProperty('displayname');
      expect(content).toMatchObject({ membership: 'join', is_direct: true });
    });

    it('refuses to write for a member who is not joined', async () => {
      const { ownProfile, sendStateEvent } = setup({
        ownMember: { membership: 'invite' },
      });

      await expect(
        firstValueFrom(
          ownProfile.setOwnRoomProfile(target, { displayName: 'Ada' }),
        ),
      ).rejects.toMatchObject({ outcome: { failure: 'invalid-input' } });
      expect(sendStateEvent).not.toHaveBeenCalled();
    });

    it('resets to the account profile, dropping a picture the account lacks', async () => {
      const { ownProfile, sendStateEvent } = setup({
        ownMember,
        accountProfile: { displayname: 'Ada Lovelace' },
      });

      await firstValueFrom(ownProfile.resetOwnRoomProfile(target));

      expect(sendStateEvent).toHaveBeenCalledWith(
        '!r:hs',
        'm.room.member',
        {
          membership: 'join',
          displayname: 'Ada Lovelace',
          is_direct: true,
          'org.example.custom': { kept: true },
        },
        '@me:hs',
      );
    });

    it('resets only the name when asked, keeping the picture set for the room', async () => {
      const { ownProfile, sendStateEvent } = setup({
        ownMember,
        accountProfile: { displayname: 'Ada Lovelace' },
      });

      await firstValueFrom(ownProfile.resetOwnRoomProfile(target, 'name'));

      expect(sendStateEvent.mock.calls[0][2]).toEqual({
        ...ownMember,
        displayname: 'Ada Lovelace',
      });
    });

    it('leaves out the authorising server of a restricted join', async () => {
      const { ownProfile, sendStateEvent } = setup({
        ownMember: {
          ...ownMember,
          join_authorised_via_users_server: '@admin:other.hs',
        },
      });

      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { displayName: 'Countess' }),
      );

      expect(sendStateEvent.mock.calls[0][2]).toEqual({
        ...ownMember,
        displayname: 'Countess',
      });
    });

    it('builds a second write on the first while the room has not echoed it yet', async () => {
      const { ownProfile, sendStateEvent } = setup({ ownMember });
      const file = new File(['x'], 'me.png', { type: 'image/png' });

      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { displayName: 'Countess' }),
      );
      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { avatar: file }),
      );

      expect(sendStateEvent.mock.calls[1][2]).toEqual({
        ...ownMember,
        displayname: 'Countess',
        avatar_url: 'mxc://a/b',
      });
    });

    it('builds on the room again once its member event has changed', async () => {
      const opts = { ownMember: { ...ownMember } };
      const { ownProfile, sendStateEvent } = setup(opts);
      const file = new File(['x'], 'me.png', { type: 'image/png' });

      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { displayName: 'Countess' }),
      );
      opts.ownMember = { ...ownMember, displayname: 'Renamed elsewhere' };
      await firstValueFrom(
        ownProfile.setOwnRoomProfile(target, { avatar: file }),
      );

      expect(sendStateEvent.mock.calls[1][2]).toMatchObject({
        displayname: 'Renamed elsewhere',
      });
    });

    it('names the reset when a member who is not joined resets', async () => {
      const { ownProfile } = setup({ ownMember: { membership: 'leave' } });

      await expect(
        firstValueFrom(ownProfile.resetOwnRoomProfile(target)),
      ).rejects.toMatchObject({
        outcome: { operation: 'reset-own-room-profile' },
      });
    });

    it('stops reporting a difference after a reset that had nothing to write', async () => {
      const opts: Parameters<typeof setup>[0] = {
        ownMember,
        accountProfile: { displayname: 'Old name' },
      };
      const { svc, ownProfile } = setup(opts);
      const differs: (boolean | null)[] = [];
      const subscription = svc
        .observe(target, { withAccountProfile: true })
        .subscribe((snapshot) =>
          differs.push(snapshot.ownProfile.differsFromAccount),
        );
      await vi.waitFor(() => expect(differs.at(-1)).toBe(true));

      // The account was renamed elsewhere and the homeserver already rewrote this room.
      opts.accountProfile = { displayname: 'Ada', avatar_url: 'mxc://hs/ada' };
      await firstValueFrom(ownProfile.resetOwnRoomProfile(target));

      expect(differs.at(-1)).toBe(false);
      subscription.unsubscribe();
    });

    it('reads the account profile only for an observer that asks for it', () => {
      const { svc, getProfileInfo } = setup({ ownMember });

      svc.observe(target).subscribe().unsubscribe();
      expect(getProfileInfo).not.toHaveBeenCalled();

      svc
        .observe(target, { withAccountProfile: true })
        .subscribe()
        .unsubscribe();
      expect(getProfileInfo).toHaveBeenCalledTimes(1);
    });

    it('reports the values in this room and whether they differ from the account', async () => {
      const { svc } = setup({
        ownMember,
        accountProfile: { displayname: 'Ada', avatar_url: 'mxc://hs/other' },
      });
      const profiles: unknown[] = [];
      const subscription = svc
        .observe(target, { withAccountProfile: true })
        .subscribe((snapshot) => profiles.push(snapshot.ownProfile));

      expect(profiles.at(-1)).toEqual({
        displayName: 'Ada',
        avatarMxc: 'mxc://hs/ada',
        differsFromAccount: null,
      });
      await vi.waitFor(() =>
        expect(profiles.at(-1)).toMatchObject({ differsFromAccount: true }),
      );
      subscription.unsubscribe();
    });

    it('reports no difference when the room carries the account profile', async () => {
      const { svc } = setup({
        ownMember,
        accountProfile: { displayname: 'Ada', avatar_url: 'mxc://hs/ada' },
      });
      const differs: (boolean | null)[] = [];
      const subscription = svc
        .observe(target, { withAccountProfile: true })
        .subscribe((snapshot) =>
          differs.push(snapshot.ownProfile.differsFromAccount),
        );

      await vi.waitFor(() => expect(differs.at(-1)).toBe(false));
      subscription.unsubscribe();
    });
  });

  it('setJoinRule is cold and writes m.room.join_rules on subscribe', async () => {
    const { svc, sendStateEvent } = setup();

    const action = svc.setJoinRule('!r:hs', JoinRule.Public);
    expect(sendStateEvent).not.toHaveBeenCalled(); // cold

    await firstValueFrom(action);
    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      { join_rule: 'public' },
      '',
    );
  });

  it('setJoinRule sends the allow list with a restricted rule', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Restricted, ['!space:hs', '!other:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'restricted',
        allow: [
          { type: 'm.room_membership', room_id: '!space:hs' },
          { type: 'm.room_membership', room_id: '!other:hs' },
        ],
      },
      '',
    );
  });

  it('setJoinRule preserves unfamiliar restricted allow entries', async () => {
    const unknown = {
      type: 'org.example.membership_claim',
      issuer: 'example.org',
    };
    const { svc, sendStateEvent } = setup({
      joinRule: JoinRule.Restricted,
      allow: [{ type: 'm.room_membership', room_id: '!old:hs' }, unknown],
    });

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Restricted, ['!new:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'restricted',
        allow: [{ type: 'm.room_membership', room_id: '!new:hs' }, unknown],
      },
      '',
    );
  });

  it('setJoinRule allows a room version 12 Space ID without a server name', async () => {
    const { svc, sendStateEvent } = setup();
    const spaceId = '!LBOfzW0JkH06c0NE00RkPmr4WWaXuhduNwR58TTi1Yc';

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Restricted, [spaceId]),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'restricted',
        allow: [{ type: 'm.room_membership', room_id: spaceId }],
      },
      '',
    );
  });

  it.each([
    ['a bare sigil', '!x'],
    [
      'a room version 12 ID of the wrong length',
      '!LBOfzW0JkH06c0NE00RkPmr4WWaXuhd',
    ],
    ['an empty server name', '!opaque:'],
  ])('setJoinRule rejects %s as an allowed Space ID', async (_, spaceId) => {
    const { svc, sendStateEvent } = setup();

    await expect(
      firstValueFrom(svc.setJoinRule('!r:hs', JoinRule.Restricted, [spaceId])),
    ).rejects.toThrow('valid Matrix Room ID');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('setJoinRule allows a Space ID whose server name carries a port', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Restricted, ['!a:b:8448']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'restricted',
        allow: [{ type: 'm.room_membership', room_id: '!a:b:8448' }],
      },
      '',
    );
  });

  it('setJoinRule rejects an invalid allowed Space ID before writing', async () => {
    const { svc, sendStateEvent } = setup();

    await expect(
      firstValueFrom(
        svc.setJoinRule('!r:hs', JoinRule.Restricted, ['not-a-room-id']),
      ),
    ).rejects.toThrow('valid Matrix Room ID');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('setJoinRule de-duplicates allowed Spaces before writing', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Restricted, ['!space:hs', '!space:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'restricted',
        allow: [{ type: 'm.room_membership', room_id: '!space:hs' }],
      },
      '',
    );
  });

  it('setJoinRule refuses a restricted rule with nothing allowed', async () => {
    // Sending this would lock every member out of a room only an admin could reopen, so it
    // is refused in the service — the one place every join-rule write passes through.
    const { svc, sendStateEvent } = setup();

    await expect(
      firstValueFrom(svc.setJoinRule('!r:hs', JoinRule.Restricted)),
    ).rejects.toThrow(/at least one space/i);
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('setJoinRule omits allow entirely for a non-restricted rule', async () => {
    // An `allow` left on a public rule is ignored by the server but misleads every client
    // that reads the state back, including our own seeding.
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Public, ['!space:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      { join_rule: 'public' },
      '',
    );
  });

  it.each([
    ['6', false, false],
    ['7', true, false],
    ['9', true, false],
    ['10', true, true],
    ['x', false, false],
  ])(
    'version %s supports knock %s, knock_restricted %s',
    (version, knock, knockRestricted) => {
      const { svc } = setup({ version });
      expect(svc.supportsKnock('!r:hs')).toBe(knock);
      expect(svc.supportsKnockRestricted('!r:hs')).toBe(knockRestricted);
    },
  );

  it('snapshot carries both knock support flags', async () => {
    const { svc } = setup({ version: '10' });
    const snapshot = await firstValueFrom(
      svc.observe({ accountId: '@me:hs', roomId: '!r:hs' }),
    );
    expect(snapshot.supportsKnock).toBe(true);
    expect(snapshot.supportsKnockRestricted).toBe(true);
  });

  it('knock_restricted save writes allow like restricted', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', KNOCK_RESTRICTED, ['!space:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      {
        join_rule: 'knock_restricted',
        allow: [{ type: 'm.room_membership', room_id: '!space:hs' }],
      },
      '',
    );
  });

  it('knock_restricted with no spaces is refused', async () => {
    const { svc, sendStateEvent } = setup();

    await expect(
      firstValueFrom(svc.setJoinRule('!r:hs', KNOCK_RESTRICTED)),
    ).rejects.toThrow(/at least one space/i);
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('knock save writes no allow', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setJoinRule('!r:hs', JoinRule.Knock, ['!space:hs']),
    );

    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.join_rules',
      { join_rule: 'knock' },
      '',
    );
  });

  it('currentAccess reads the allowed spaces of a knock_restricted rule', () => {
    const { svc } = setup({
      joinRule: 'knock_restricted',
      allow: [{ type: 'm.room_membership', room_id: '!space:hs' }],
    });

    expect(svc.currentAccess('!r:hs').allowedSpaceIds).toEqual(['!space:hs']);
  });

  it('currentAccess reads the allowed spaces of a restricted rule', () => {
    const { svc } = setup({
      joinRule: 'restricted',
      allow: [
        { type: 'm.room_membership', room_id: '!space:hs' },
        { type: 'm.room_membership', room_id: '!two:hs' },
      ],
    });

    expect(svc.currentAccess('!r:hs').allowedSpaceIds).toEqual([
      '!space:hs',
      '!two:hs',
    ]);
  });

  it('setJoinRule rejects rather than writing when signed out', async () => {
    // Every write in this service defers its signed-in check to subscribe time, so a
    // caller that built the Observable before a logout must not reach sendStateEvent.
    const { svc, sendStateEvent } = setup({ signedOut: true });

    await expect(
      firstValueFrom(svc.setJoinRule('!r:hs', JoinRule.Public)),
    ).rejects.toThrow(/not signed in/i);
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('currentIdentity is blank when signed out', () => {
    // The opener calls this synchronously just before creating the dialog; throwing here
    // would take the whole settings dialog down rather than open it empty.
    const { svc } = setup({ signedOut: true, name: 'Design', topic: 'T' });

    expect(svc.currentIdentity('!r:hs')).toEqual({
      name: '',
      topic: '',
      avatarMxc: null,
    });
  });

  it('currentIdentity is blank for a room the client does not have', () => {
    const { svc } = setup({ noRoom: true });

    expect(svc.currentIdentity('!r:hs')).toEqual({
      name: '',
      topic: '',
      avatarMxc: null,
    });
  });

  it('currentAccess falls back to the spec defaults when signed out', () => {
    const { svc } = setup({ signedOut: true, joinRule: 'public' });

    expect(svc.currentAccess('!r:hs')).toEqual({
      joinRule: JoinRule.Invite,
      historyVisibility: HistoryVisibility.Shared,
      guestAccess: GuestAccess.Forbidden,
      allowedSpaceIds: [],
    });
  });

  it('supportsRestricted is false when signed out', () => {
    // False rather than throwing: the room dialog asks this to decide whether to OFFER
    // restricted, and a wrong `true` would present a choice that cannot be written.
    const { svc } = setup({ signedOut: true, version: '10' });

    expect(svc.supportsRestricted('!r:hs')).toBe(false);
  });

  it('editableFields grants nothing when signed out', () => {
    const { svc } = setup({ signedOut: true });

    expect(svc.editableFields('!r:hs')).toEqual({
      name: false,
      topic: false,
      avatar: false,
      joinRule: false,
      history: false,
      guestAccess: false,
      serverAcl: false,
    });
  });

  it('currentAccess ignores an allow list left under a non-restricted rule', () => {
    // Inert state some other client left behind. Surfacing it would make the dialog see an
    // access change where there is none, and then write one on an unrelated save.
    const { svc } = setup({
      joinRule: 'public',
      allow: [{ type: 'm.room_membership', room_id: '!stale:hs' }],
    });

    expect(svc.currentAccess('!r:hs').allowedSpaceIds).toEqual([]);
  });

  it('currentAccess collapses a repeated allow entry', () => {
    // A caller comparing this against a list it built cannot tell ['!a','!a'] from ['!a']
    // by size, so the duplicate has to go before it is ever handed out.
    const { svc } = setup({
      joinRule: 'restricted',
      allow: [
        { type: 'm.room_membership', room_id: '!a:hs' },
        { type: 'm.room_membership', room_id: '!a:hs' },
      ],
    });

    expect(svc.currentAccess('!r:hs').allowedSpaceIds).toEqual(['!a:hs']);
  });

  it('currentAccess drops malformed allow entries rather than surfacing them', () => {
    // The list is arbitrary state any client may have written. An empty-string id read back
    // here would be written straight back out on the next save.
    const { svc } = setup({
      joinRule: 'restricted',
      allow: [
        { type: 'm.room_membership', room_id: '!good:hs' },
        { type: 'm.room_membership' },
        { type: 'm.room_membership', room_id: '' },
        { type: 'something.else', room_id: '!bad:hs' },
        null,
        'nonsense',
      ],
    });

    expect(svc.currentAccess('!r:hs').allowedSpaceIds).toEqual(['!good:hs']);
  });

  it('supportsRestricted accepts room version 8, where MSC3083 landed', () => {
    expect(setup({ version: '8' }).svc.supportsRestricted('!r:hs')).toBe(true);
  });

  it('supportsRestricted rejects a room older than version 8', () => {
    // Version 7 accepts the string and enforces nothing, so the room silently stays as
    // open as it was — worse than refusing the option.
    expect(setup({ version: '7' }).svc.supportsRestricted('!r:hs')).toBe(false);
  });

  it('supportsRestricted rejects an unparseable version', () => {
    expect(
      setup({ version: 'org.example.9' }).svc.supportsRestricted('!r:hs'),
    ).toBe(false);
  });

  it('supportsRestricted is false for a room the client does not have', () => {
    expect(setup({ noRoom: true }).svc.supportsRestricted('!r:hs')).toBe(false);
  });

  it('setHistoryVisibility is cold and writes m.room.history_visibility', async () => {
    const { svc, sendStateEvent } = setup();

    await firstValueFrom(
      svc.setHistoryVisibility('!r:hs', HistoryVisibility.WorldReadable),
    );
    expect(sendStateEvent).toHaveBeenCalledWith(
      '!r:hs',
      'm.room.history_visibility',
      { history_visibility: 'world_readable' },
      '',
    );
  });

  it('setGuestAccess is cold and writes only m.room.guest_access', async () => {
    const { svc, sendStateEvent } = setup();

    const write = svc.setGuestAccess('!r:hs', GuestAccess.CanJoin);
    expect(sendStateEvent).not.toHaveBeenCalled();
    await firstValueFrom(write);

    expect(sendStateEvent.mock.calls).toEqual([
      ['!r:hs', 'm.room.guest_access', { guest_access: 'can_join' }, ''],
    ]);
  });

  it('setGuestAccess refuses a role that may not send m.room.guest_access', async () => {
    const { svc, sendStateEvent } = setup({
      may: (type) => type !== 'm.room.guest_access',
    });

    await expect(
      firstValueFrom(svc.setGuestAccess('!r:hs', GuestAccess.Forbidden)),
    ).rejects.toThrow();
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('currentAccess reads an unfamiliar guest access value as forbidden', () => {
    const { svc } = setup({ guestAccess: 'org.example.maybe' });

    expect(svc.currentAccess('!r:hs').guestAccess).toBe(GuestAccess.Forbidden);
  });

  it('currentAccess reads the room state', () => {
    const { svc } = setup({
      joinRule: 'public',
      historyVisibility: 'world_readable',
      guestAccess: 'can_join',
    });
    expect(svc.currentAccess('!r:hs')).toEqual({
      joinRule: JoinRule.Public,
      historyVisibility: HistoryVisibility.WorldReadable,
      guestAccess: GuestAccess.CanJoin,
      allowedSpaceIds: [],
    });
  });

  it('currentAccess falls back to the spec defaults when state is absent', () => {
    const { svc } = setup(); // no join_rules / history_visibility state
    expect(svc.currentAccess('!r:hs')).toEqual({
      joinRule: JoinRule.Invite,
      historyVisibility: HistoryVisibility.Shared,
      guestAccess: GuestAccess.Forbidden,
      allowedSpaceIds: [],
    });
  });

  it('currentIdentity reads name, topic and avatar from state', () => {
    const { svc } = setup({
      name: 'General',
      topic: 'The topic',
      avatarUrl: 'mxc://hs/abc',
    });

    expect(svc.currentIdentity('!r:hs')).toEqual({
      name: 'General',
      topic: 'The topic',
      avatarMxc: 'mxc://hs/abc',
    });
  });

  it('currentIdentity returns blanks rather than inventing a name', () => {
    // The SDK's Room.name fabricates a display name from the member list for a nameless room.
    // Seeding a form with that would compare the user's input against something nobody typed,
    // and then write the invention back as a real name.
    const { svc } = setup();

    expect(svc.currentIdentity('!r:hs')).toEqual({
      name: '',
      topic: '',
      avatarMxc: null,
    });
  });

  it('editableFields reflects per-field power (name yes, the rest no)', () => {
    const { svc } = setup({ may: (type) => type === 'm.room.name' });
    expect(svc.editableFields('!r:hs')).toEqual({
      name: true,
      topic: false,
      avatar: false,
      joinRule: false,
      history: false,
      guestAccess: false,
      serverAcl: false,
    });
  });

  it('editableFields is all-false when the room is unknown', () => {
    const { svc } = setup({ noRoom: true });
    expect(svc.editableFields('!r:hs')).toEqual({
      name: false,
      topic: false,
      avatar: false,
      joinRule: false,
      history: false,
      guestAccess: false,
      serverAcl: false,
    });
  });

  it('keeps exact Account ownership after the active Account changes', async () => {
    const { svc, activeUserId, accountIds, clientFor, setRoomName } = setup();
    activeUserId.set('@other:hs');
    accountIds.set(['@me:hs', '@other:hs']);

    await firstValueFrom(
      svc.setName({ accountId: '@me:hs', roomId: '!r:hs' }, 'Exact target'),
    );

    expect(clientFor).toHaveBeenCalledWith('@me:hs');
    expect(setRoomName).toHaveBeenCalledWith('!r:hs', 'Exact target');
  });

  it('observes exact Room state and never retargets when Account activity changes', () => {
    const { svc, activeUserId, setIdentity, emitState } = setup({
      name: 'Before',
      topic: 'Original',
    });
    const snapshots: string[] = [];
    const subscription = svc
      .observe({ accountId: '@me:hs', roomId: '!r:hs' })
      .subscribe((snapshot) => snapshots.push(snapshot.identity.name));

    expect(snapshots.at(-1)).toBe('Before');
    activeUserId.set('@other:hs');
    setIdentity('After', 'Remote');
    emitState();

    expect(snapshots.at(-1)).toBe('After');
    subscription.unsubscribe();
  });

  it('shows encryption on for a room the crypto store has as encrypted when its state lacks the event', async () => {
    const { svc } = setup({ stateEncrypted: false, storeEncrypted: true });
    const snapshots: { encrypted: boolean | null; advanced: boolean }[] = [];
    const subscription = svc
      .observe({ accountId: '@me:hs', roomId: '!r:hs' })
      .subscribe((snapshot) =>
        snapshots.push({
          encrypted: snapshot.encrypted,
          advanced: snapshot.advanced.encrypted,
        }),
      );

    await vi.waitFor(() =>
      expect(snapshots.at(-1)).toEqual({ encrypted: true, advanced: true }),
    );
    subscription.unsubscribe();
  });

  it('keeps encryption off when the room state and the crypto store both say so', async () => {
    const { svc } = setup({ stateEncrypted: false });
    const snapshots: (boolean | null)[] = [];
    const subscription = svc
      .observe({ accountId: '@me:hs', roomId: '!r:hs' })
      .subscribe((snapshot) => snapshots.push(snapshot.encrypted));
    await new Promise((resolve) => setTimeout(resolve));

    expect(snapshots.at(-1)).toBe(false);
    subscription.unsubscribe();
  });

  it('reports encryption as unknown, so nothing offers to turn it on, until the crypto store answers', async () => {
    let answer!: (encrypted: boolean) => void;
    const { svc } = setup({
      stateEncrypted: false,
      store: () => new Promise((done) => (answer = done)),
    });
    const target = { accountId: '@me:hs', roomId: '!r:hs' };
    const snapshots: (boolean | null)[] = [];
    const subscription = svc
      .observe(target)
      .subscribe((snapshot) => snapshots.push(snapshot.encrypted));

    expect(snapshots).toEqual([null]);
    expect(svc.snapshot(target).encrypted).toBeNull();
    answer(false);
    await vi.waitFor(() => expect(snapshots.at(-1)).toBe(false));
    subscription.unsubscribe();
  });

  it('shows encryption on when the crypto store fails to answer', async () => {
    const { svc } = setup({
      stateEncrypted: false,
      store: () => Promise.reject(new Error('store unavailable')),
    });
    const snapshots: (boolean | null)[] = [];
    const subscription = svc
      .observe({ accountId: '@me:hs', roomId: '!r:hs' })
      .subscribe((snapshot) => snapshots.push(snapshot.encrypted));

    await vi.waitFor(() => expect(snapshots.at(-1)).toBe(true));
    subscription.unsubscribe();
  });

  it('classifies a signed-out exact target without inventing readable state', () => {
    const { svc, accountIds } = setup({ name: 'Private', topic: 'Secret' });
    accountIds.set([]);

    expect(
      svc.snapshot({ accountId: '@me:hs', roomId: '!r:hs' }),
    ).toMatchObject({
      availability: 'account-unavailable',
      identity: { name: '', topic: '', avatarMxc: null },
      encrypted: null,
    });
  });

  it('recomputes the advanced details when Room state changes', () => {
    const opts: { tombstone?: string } = {};
    const { svc, emitState } = setup(opts);
    const successors: (string | null)[] = [];
    const subscription = svc
      .observe({ accountId: '@me:hs', roomId: '!r:hs' })
      .subscribe((snapshot) => successors.push(snapshot.advanced.successor));

    expect(
      svc.snapshot({ accountId: '@me:hs', roomId: '!r:hs' }).advanced,
    ).toMatchObject({ roomId: '!r:hs', version: null, successor: null });
    opts.tombstone = '!next:hs';
    emitState();

    expect(successors.at(-1)).toBe('!next:hs');
    subscription.unsubscribe();
  });

  it('lists no bridges for an unbridged Room', () => {
    const { svc } = setup();
    expect(
      svc.snapshot({ accountId: '@me:hs', roomId: '!r:hs' }).bridges,
    ).toEqual({ listed: [], unlistedCount: 0 });
  });

  it('lists the bridges the Room state names', () => {
    const { svc } = setup({
      bridgeEvents: [
        new MatrixEvent({
          type: 'm.bridge',
          state_key: 'irc',
          sender: '@admin:hs',
          content: { protocol: { id: 'irc' } },
        }),
      ],
    });
    expect(
      svc.snapshot({ accountId: '@me:hs', roomId: '!r:hs' }).bridges.listed,
    ).toMatchObject([
      { stateKey: 'irc', protocol: 'irc', sender: '@admin:hs' },
    ]);
  });

  it('lists every current state event as a plain copy of its JSON', () => {
    const create = new MatrixEvent({
      type: 'm.room.create',
      state_key: '',
      sender: '@me:hs',
      content: { room_version: '10' },
    });
    const member = new MatrixEvent({
      type: 'm.room.member',
      state_key: '@me:hs',
      sender: '@me:hs',
      content: { membership: 'join' },
    });
    const { svc } = setup({
      events: new Map([
        ['m.room.create', new Map([['', create]])],
        ['m.room.member', new Map([['@me:hs', member]])],
      ]),
    });

    const entries = svc.stateEvents({ accountId: '@me:hs', roomId: '!r:hs' });

    expect(entries).toEqual([
      {
        type: 'm.room.create',
        stateKey: '',
        event: expect.objectContaining({
          type: 'm.room.create',
          content: { room_version: '10' },
        }),
      },
      {
        type: 'm.room.member',
        stateKey: '@me:hs',
        event: expect.objectContaining({ content: { membership: 'join' } }),
      },
    ]);
    expect(entries[0].event).not.toBe(create.event);
  });

  it('lists no state for a Room the Account cannot see', () => {
    const { svc } = setup({ noRoom: true });
    expect(svc.stateEvents({ accountId: '@me:hs', roomId: '!r:hs' })).toEqual(
      [],
    );
  });
});
