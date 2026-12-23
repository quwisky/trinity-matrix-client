import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { EventType, KnownMembership } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import {
  RoomActionPermissionError,
  RoomActionPermissionsService,
} from './room-action-permissions.service';
import { RoomAdministrationProjectionState } from './room-administration-projection-state.service';

interface MemberState {
  membership: KnownMembership;
  powerLevel: number;
}

interface ClientFixture {
  readonly client: {
    getRoom: Mock;
    getUserId: Mock;
    on: Mock;
    off: Mock;
  };
  readonly members: Map<string, MemberState>;
  readonly rules: {
    invite: number;
    kick: number;
    ban: number;
    state: number;
    stateByType: Record<string, number>;
  };
}

const activeUserId = signal<string | null>('@me:hs');

beforeEach(() => activeUserId.set('@me:hs'));

function clientFixture(
  userId = '@me:hs',
  overrides: {
    membership?: KnownMembership;
    myPower?: number;
    targetPower?: number;
    targetMembership?: KnownMembership;
  } = {},
): ClientFixture {
  const members = new Map<string, MemberState>([
    [
      userId,
      {
        membership: overrides.membership ?? KnownMembership.Join,
        powerLevel: overrides.myPower ?? 50,
      },
    ],
    [
      '@target:hs',
      {
        membership: overrides.targetMembership ?? KnownMembership.Join,
        powerLevel: overrides.targetPower ?? 0,
      },
    ],
  ]);
  const rules = {
    invite: 50,
    kick: 50,
    ban: 50,
    state: 50,
    stateByType: {} as Record<string, number>,
  };
  const state = {
    hasSufficientPowerLevelFor: (
      action: 'invite' | 'kick' | 'ban',
      power: number,
    ) => power >= rules[action],
    maySendStateEvent: (type: string, actor: string) =>
      (members.get(actor)?.powerLevel ?? 0) >=
      (rules.stateByType[type] ?? rules.state),
  };
  const room = {
    getMyMembership: () => members.get(userId)?.membership,
    getMember: (id: string) => members.get(id) ?? null,
    getLiveTimeline: () => ({ getState: () => state }),
  };
  return {
    members,
    rules,
    client: {
      getRoom: vi.fn((roomId: string) => (roomId === '!room:hs' ? room : null)),
      getUserId: vi.fn(() => userId),
      on: vi.fn(),
      off: vi.fn(),
    },
  };
}

function setup(initial = clientFixture()) {
  let current = initial;
  const clients = new Map<string, ClientFixture>([
    [initial.client.getUserId() as string, initial],
  ]);
  let initialized = true;
  TestBed.configureTestingModule({
    providers: [
      RoomActionPermissionsService,
      MockProvider(MatrixClientService, {
        get isInitialized() {
          return initialized;
        },
        get instance() {
          return current.client as never;
        },
        clientFor: (accountId: string) =>
          (clients.get(accountId)?.client as never) ?? null,
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  const projectionState = TestBed.inject(RoomAdministrationProjectionState);
  projectionState.select(activeUserId(), '!room:hs');
  projectionState.update('permissions', 'available', 'retained');
  return {
    service: TestBed.inject(RoomActionPermissionsService),
    useClient: (next: ClientFixture, userId = '@other:hs') => {
      current = next;
      clients.set(userId, next);
      activeUserId.set(userId);
      projectionState.select(userId, '!room:hs');
      projectionState.update('permissions', 'available', 'retained');
    },
    signOut: () => {
      initialized = false;
      activeUserId.set(null);
      projectionState.release();
    },
    projectionState,
  };
}

function stateHandler(client: ClientFixture['client']) {
  return client.on.mock.calls.find(
    ([event]) => event === 'RoomState.events',
  )?.[1] as ((event: { getType(): string }) => void) | undefined;
}

function event(type: string) {
  return { getType: () => type };
}

describe('RoomActionPermissionsService', () => {
  it('reads exact-account permissions independently of the active account', () => {
    const selected = clientFixture('@selected:hs', { myPower: 100 });
    const active = clientFixture('@active:hs', { myPower: 0 });
    const { service, useClient } = setup(selected);

    useClient(active, '@active:hs');

    expect(service.room('!room:hs').curateSpace.available).toBe(false);
    expect(
      service.roomFor({
        accountId: '@selected:hs',
        roomId: '!room:hs',
      }).curateSpace.available,
    ).toBe(true);
    expect(
      service.settingsFor({
        accountId: '@selected:hs',
        roomId: '!room:hs',
      }).name.available,
    ).toBe(true);
    expect(
      service.settingsFor({
        accountId: '@active:hs',
        roomId: '!room:hs',
      }).name.available,
    ).toBe(false);
  });

  it('keeps exact member, role and unban authority on the opening account', () => {
    const selected = clientFixture('@selected:hs', {
      myPower: 100,
      targetPower: 0,
    });
    const active = clientFixture('@active:hs', {
      myPower: 0,
      targetPower: 100,
    });
    const { service, useClient } = setup(selected);
    const target = {
      accountId: '@selected:hs',
      roomId: '!room:hs',
    } as const;

    useClient(active, '@active:hs');

    expect(service.member(target, '@target:hs').kick.available).toBe(true);
    expect(service.role(target, '@target:hs', 50).available).toBe(true);
    selected.members.get('@target:hs')!.membership = KnownMembership.Ban;
    expect(service.unban(target, '@target:hs').available).toBe(true);
    expect(service.unban('!room:hs', '@target:hs').available).toBe(false);
  });

  it('requires a joined actor and the effective invite/state thresholds', () => {
    const fixture = clientFixture('@me:hs', { myPower: 49 });
    const { service } = setup(fixture);

    expect(service.room('!room:hs')).toMatchObject({
      invite: { available: false },
      curateSpace: { available: false },
    });

    fixture.members.get('@me:hs')!.powerLevel = 50;
    expect(service.room('!room:hs')).toEqual({
      invite: { available: true, reasonKey: null },
      curateSpace: { available: true, reasonKey: null },
    });

    fixture.members.get('@me:hs')!.membership = KnownMembership.Leave;
    expect(service.room('!room:hs').invite.reasonKey).toBe(
      'roomPermission.joinToUse',
    );
  });

  it('projects every settings field from the live state-event threshold', () => {
    const fixture = clientFixture('@me:hs', { myPower: 49 });
    const { service } = setup(fixture);

    expect(Object.values(service.settings('!room:hs'))).toHaveLength(13);
    expect(service.settings('!room:hs').permissions.reasonKey).toBe(
      'roomPermission.permissions',
    );
    expect(
      Object.values(service.settings('!room:hs')).every(
        (permission) => !permission.available && !!permission.reasonKey,
      ),
    ).toBe(true);

    fixture.members.get('@me:hs')!.powerLevel = 50;
    expect(
      Object.values(service.settings('!room:hs')).every(
        (permission) => permission.available && permission.reasonKey === null,
      ),
    ).toBe(true);
  });

  it('allows an upgrade only to members who may send the tombstone', () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType[EventType.RoomTombstone] = 100;
    const { service } = setup(fixture);

    expect(service.settings('!room:hs').name.available).toBe(true);
    expect(service.settings('!room:hs').upgrade).toEqual({
      available: false,
      reasonKey: 'roomPermission.upgrade',
    });

    fixture.members.get('@me:hs')!.powerLevel = 100;
    expect(
      service.settingsFor({ accountId: '@me:hs', roomId: '!room:hs' }).upgrade,
    ).toEqual({ available: true, reasonKey: null });
  });

  it('denies guest access alone when only m.room.guest_access is out of reach', () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType[EventType.RoomGuestAccess] = 100;
    const { service } = setup(fixture);

    const settings = service.settings('!room:hs');
    expect(settings.joinRule.available).toBe(true);
    expect(settings.history.available).toBe(true);
    expect(settings.guestAccess).toEqual({
      available: false,
      reasonKey: 'roomPermission.guestAccess',
    });
  });

  it('denies the server ACL alone when only m.room.server_acl is out of reach', () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType[EventType.RoomServerAcl] = 100;
    const { service } = setup(fixture);

    const settings = service.settings('!room:hs');
    expect(settings.joinRule.available).toBe(true);
    expect(settings.serverAcl).toEqual({
      available: false,
      reasonKey: 'roomPermission.serverAcl',
    });
  });

  it('allows turning on encryption only to members who may send m.room.encryption', () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType[EventType.RoomEncryption] = 100;
    const { service } = setup(fixture);

    expect(service.settings('!room:hs').name.available).toBe(true);
    expect(service.settings('!room:hs').encryption).toEqual({
      available: false,
      reasonKey: 'roomPermission.encryption',
    });

    fixture.members.get('@me:hs')!.powerLevel = 100;
    expect(
      service.settingsFor({ accountId: '@me:hs', roomId: '!room:hs' })
        .encryption,
    ).toEqual({ available: true, reasonKey: null });
  });

  it('lets only members who may change the addresses list the room in the directory', () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType[EventType.RoomCanonicalAlias] = 100;
    const { service } = setup(fixture);

    expect(service.settings('!room:hs').directory).toEqual({
      available: false,
      reasonKey: 'roomPermission.directory',
    });

    fixture.members.get('@me:hs')!.powerLevel = 100;
    expect(
      service.settingsFor({ accountId: '@me:hs', roomId: '!room:hs' })
        .directory,
    ).toEqual({ available: true, reasonKey: null });
  });

  it("lets only members who may send m.room.image_pack change the room's emoji", () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    fixture.rules.stateByType['m.room.image_pack'] = 100;
    const { service } = setup(fixture);

    expect(service.settings('!room:hs').name.available).toBe(true);
    expect(service.settings('!room:hs').imagePack).toEqual({
      available: false,
      reasonKey: 'roomPermission.imagePack',
    });

    fixture.members.get('@me:hs')!.powerLevel = 100;
    expect(
      service.settingsFor({ accountId: '@me:hs', roomId: '!room:hs' })
        .imagePack,
    ).toEqual({ available: true, reasonKey: null });
  });

  it.each([
    { myPower: 49, targetPower: 0, kick: false, ban: false, setPower: false },
    { myPower: 50, targetPower: 50, kick: false, ban: false, setPower: false },
    { myPower: 50, targetPower: 49, kick: true, ban: true, setPower: true },
    {
      myPower: Number.POSITIVE_INFINITY,
      targetPower: Number.POSITIVE_INFINITY,
      kick: false,
      ban: false,
      setPower: false,
    },
  ])(
    'applies thresholds and strict rank for member actions ($myPower over $targetPower)',
    ({ myPower, targetPower, kick, ban, setPower }) => {
      const { service } = setup(
        clientFixture('@me:hs', { myPower, targetPower }),
      );

      expect(service.member('!room:hs', '@target:hs')).toMatchObject({
        kick: { available: kick },
        ban: { available: ban },
        setPower: { available: setPower },
        myPower,
        targetPower,
      });
    },
  );

  it('only assigns roles at or below the actor and never targets self', () => {
    const { service } = setup(
      clientFixture('@me:hs', { myPower: 50, targetPower: 0 }),
    );

    expect(service.role('!room:hs', '@target:hs', 50).available).toBe(true);
    expect(service.role('!room:hs', '@target:hs', 51).reasonKey).toBe(
      'roomPermission.roleAboveOwn',
    );
    expect(service.member('!room:hs', '@me:hs').kick.available).toBe(false);
  });

  it.each([
    ['an admin', 100],
    ['another creator', Infinity],
  ])(
    'blocks %s from changing the role of a room version 12 creator',
    (_, myPower) => {
      // matrix-js-sdk gives a version 12 creator infinite power; the server refuses any
      // power-level event that lists them, so the roles UI must not offer the change.
      const { service } = setup(
        clientFixture('@me:hs', {
          myPower,
          targetPower: Infinity,
        }),
      );

      const demotion = service.role('!room:hs', '@target:hs', 0);
      expect(demotion.available).toBe(false);
      expect(demotion.reasonKey).toBe('roomPermission.lowerRoleOnly');
      expect(service.member('!room:hs', '@target:hs').setPower.available).toBe(
        false,
      );
    },
  );

  it.each([KnownMembership.Invite, KnownMembership.Knock])(
    'lets a higher-ranked moderator remove someone whose membership is %s',
    (targetMembership) => {
      const fixture = clientFixture('@me:hs', { targetMembership });
      const { service } = setup(fixture);

      expect(service.member('!room:hs', '@target:hs').kick.available).toBe(
        true,
      );
      fixture.members.get('@target:hs')!.powerLevel = 50;
      expect(service.member('!room:hs', '@target:hs').kick.reasonKey).toBe(
        'roomPermission.lowerRoleOnly',
      );
      fixture.members.get('@target:hs')!.powerLevel = 0;
      fixture.rules.kick = 60;
      expect(service.member('!room:hs', '@target:hs').kick.available).toBe(
        false,
      );
    },
  );

  it('still refuses to remove someone who has left', () => {
    const { service } = setup(
      clientFixture('@me:hs', { targetMembership: KnownMembership.Leave }),
    );

    expect(service.member('!room:hs', '@target:hs').kick.reasonKey).toBe(
      'roomPermission.memberLeft',
    );
  });

  it('requires ban and kick thresholds plus strict rank to unban', () => {
    const fixture = clientFixture('@me:hs', {
      myPower: 50,
      targetPower: 0,
      targetMembership: KnownMembership.Ban,
    });
    const { service } = setup(fixture);

    expect(service.unban('!room:hs', '@target:hs').available).toBe(true);
    fixture.rules.kick = 60;
    expect(service.unban('!room:hs', '@target:hs').available).toBe(false);
    fixture.rules.kick = 50;
    fixture.members.get('@target:hs')!.powerLevel = 50;
    expect(service.unban('!room:hs', '@target:hs').reasonKey).toBe(
      'roomPermission.unbanLowerRoleOnly',
    );
  });

  it('invalidates consumers for remote threshold and membership changes only', async () => {
    const fixture = clientFixture('@me:hs', { myPower: 50 });
    const { service } = setup(fixture);
    service.runProjection().subscribe();
    const canInvite = computed(() => service.room('!room:hs').invite.available);
    expect(canInvite()).toBe(true);

    fixture.rules.invite = 60;
    stateHandler(fixture.client)?.(event(EventType.RoomTopic));
    await Promise.resolve();
    expect(canInvite()).toBe(true);

    stateHandler(fixture.client)?.(event(EventType.RoomPowerLevels));
    await Promise.resolve();
    expect(canInvite()).toBe(false);

    fixture.members.get('@me:hs')!.membership = KnownMembership.Leave;
    stateHandler(fixture.client)?.(event(EventType.RoomMember));
    await Promise.resolve();
    expect(service.room('!room:hs').invite.available).toBe(false);
  });

  it('rebinds on account switch and never exposes a detached client', () => {
    const first = clientFixture('@me:hs', { myPower: 50 });
    const second = clientFixture('@other:hs', { myPower: 0 });
    const { service, useClient, signOut } = setup(first);
    service.runProjection().subscribe();
    const firstHandler = stateHandler(first.client);

    useClient(second);
    TestBed.tick();
    expect(first.client.off).toHaveBeenCalledWith(
      'RoomState.events',
      firstHandler,
    );
    expect(second.client.on).toHaveBeenCalledWith(
      'RoomState.events',
      expect.any(Function),
    );
    expect(service.room('!room:hs').invite.available).toBe(false);

    signOut();
    expect(service.room('!room:hs').invite.available).toBe(false);
  });

  it('throws a typed error when a final mutation guard fails', () => {
    const { service } = setup();
    const availability = {
      available: false,
      reasonKey: 'roomPermission.invite',
    } as const;

    expect(() => service.assert(availability)).toThrowError(
      RoomActionPermissionError,
    );
    expect(new RoomActionPermissionError(availability).messageKey).toBe(
      'roomPermission.invite',
    );
    expect(() =>
      service.assert({ available: true, reasonKey: null }),
    ).not.toThrow();
  });

  it('blocks state-backed actions while current permission authority is unavailable', () => {
    const { service, projectionState } = setup();
    projectionState.update('permissions', 'failed', 'retained');

    expect(service.room('!room:hs').invite).toMatchObject({
      available: false,
      reasonKey: 'roomPermission.unavailable',
    });
    expect(service.settings('!room:hs').topic.available).toBe(false);
    expect(service.settings('!room:hs').upgrade.available).toBe(false);
    expect(service.settings('!room:hs').encryption.available).toBe(false);
    expect(service.settings('!room:hs').directory.available).toBe(false);
    expect(service.settings('!room:hs').imagePack.available).toBe(false);
    expect(service.member('!room:hs', '@target:hs').ban.available).toBe(false);
    expect(service.unban('!room:hs', '@target:hs').available).toBe(false);
  });

  it('keeps an exact-account read with its own current client authorization usable', () => {
    const { service, projectionState } = setup();
    projectionState.update('permissions', 'failed', 'retained');

    expect(
      service.roomFor({ accountId: '@me:hs', roomId: '!room:hs' }).invite
        .available,
    ).toBe(true);
  });
});
