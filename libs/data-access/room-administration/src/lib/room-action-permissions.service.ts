import { Injectable, inject, signal } from '@angular/core';
import {
  EventType,
  KnownMembership,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  RoomStateEvent,
} from 'matrix-js-sdk';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { IMAGE_PACK_EVENT_TYPE } from '@trinity/data-access/media';
import { liveRoomState } from '@trinity/util/matrix';
import type { Observable } from 'rxjs';
import { RoomAdministrationError } from './room-administration-error';
import { RoomAdministrationProjectionState } from './room-administration-projection-state.service';

/** A `common` key that says why an action is unavailable. */
export type RoomPermissionReasonKey = `roomPermission.${string}`;

export interface ActionAvailability {
  readonly available: boolean;
  readonly reasonKey: RoomPermissionReasonKey | null;
}

export interface RoomActionPermissions {
  readonly invite: ActionAvailability;
  readonly curateSpace: ActionAvailability;
}

export interface RoomActionPermissionsKey {
  readonly accountId: string;
  readonly roomId: string;
}

/** Live authorization for every state-backed field in room and space settings. */
export interface RoomSettingsPermissions {
  readonly name: ActionAvailability;
  readonly topic: ActionAvailability;
  readonly avatar: ActionAvailability;
  readonly joinRule: ActionAvailability;
  readonly history: ActionAvailability;
  readonly guestAccess: ActionAvailability;
  /** Choosing which servers may take part, which sends `m.room.server_acl`. */
  readonly serverAcl: ActionAvailability;
  readonly aliases: ActionAvailability;
  /** Upgrading the room, which sends `m.room.tombstone` into it. */
  readonly upgrade: ActionAvailability;
  /** Turning on encryption, which sends `m.room.encryption`. */
  readonly encryption: ActionAvailability;
  /** Listing the room in its homeserver's directory, which servers gate like the addresses. */
  readonly directory: ActionAvailability;
  /** Editing the room's emoji, which sends `m.room.image_pack`. */
  readonly imagePack: ActionAvailability;
  /** Changing the room's power levels, which sends `m.room.power_levels`. */
  readonly permissions: ActionAvailability;
}

export interface MemberActionPermissions {
  readonly kick: ActionAvailability;
  readonly ban: ActionAvailability;
  readonly setPower: ActionAvailability;
  readonly myPower: number;
  readonly targetPower: number;
}

export class RoomActionPermissionError extends RoomAdministrationError {
  constructor(readonly availability: ActionAvailability) {
    super(
      {
        kind: 'rejected',
        failure: 'permission-denied',
        recovery: 'refresh-authority',
        operation: 'authorize-room-action',
      },
      'This room action is unavailable.',
      undefined,
      availability.reasonKey ?? undefined,
    );
    this.name = 'RoomActionPermissionError';
  }
}

interface PermissionContext {
  readonly room: Room;
  readonly userId: string;
  readonly myPower: number;
}

const ALLOWED: ActionAvailability = { available: true, reasonKey: null };

const denied = (reasonKey: RoomPermissionReasonKey): ActionAvailability => ({
  available: false,
  reasonKey,
});

const UNAVAILABLE: RoomPermissionReasonKey = 'roomPermission.unavailable';

/** Matrix lets a higher-ranked moderator remove invited and knocking users, not only joined ones. */
const MANAGEABLE_MEMBERSHIPS: ReadonlySet<string> = new Set([
  KnownMembership.Join,
  KnownMembership.Invite,
  KnownMembership.Knock,
]);

/**
 * Live Matrix authorization for permission-sensitive room actions.
 *
 * Callers read synchronous view models, while a filtered room-state projection supplies
 * the signal dependency that makes those reads update after remote power-level or
 * membership changes. Mutation services also read this class inside their cold action so
 * a permission revoked while a picker or confirmation is open is checked again immediately
 * before the homeserver write.
 */
@Injectable({ providedIn: 'root' })
export class RoomActionPermissionsService {
  private readonly matrix = inject(MatrixClientService);
  private readonly projectionState = inject(RoomAdministrationProjectionState);
  private readonly revision = signal(0);

  private readonly onStateEvent = (event: MatrixEvent): void => {
    if (
      event.getType() === EventType.RoomPowerLevels ||
      event.getType() === EventType.RoomMember
    ) {
      this.projection.schedule();
    }
  };

  private readonly projection = projectFromClient({
    id: 'room-administration.action-permissions',
    matrix: this.matrix,
    bind: (client) => client.on(RoomStateEvent.Events, this.onStateEvent),
    unbind: (client) => client.off(RoomStateEvent.Events, this.onStateEvent),
    rebuild: () => this.revision.update((value) => value + 1),
    reset: () => this.revision.update((value) => value + 1),
  });

  /** Cold authority projection retained by the Room Administration session lifetime. */
  runProjection(): Observable<void> {
    return this.projection.run();
  }

  /** Repair this retained projection without adding another listener owner. */
  retryProjection(): void {
    this.projection.schedule();
  }

  room(roomId: string): RoomActionPermissions {
    const freshness = this.freshness(roomId);
    if (freshness) return { invite: freshness, curateSpace: freshness };
    return this.roomPermissions(this.context(roomId));
  }

  roomFor(key: RoomActionPermissionsKey): RoomActionPermissions {
    this.revision();
    return this.roomPermissions(
      this.contextForClient(this.matrix.clientFor(key.accountId), key.roomId),
    );
  }

  settings(roomId: string): RoomSettingsPermissions {
    const freshness = this.freshness(roomId);
    if (freshness) {
      return {
        name: freshness,
        topic: freshness,
        avatar: freshness,
        joinRule: freshness,
        history: freshness,
        guestAccess: freshness,
        serverAcl: freshness,
        aliases: freshness,
        upgrade: freshness,
        encryption: freshness,
        directory: freshness,
        imagePack: freshness,
        permissions: freshness,
      };
    }
    return this.settingsPermissions(this.context(roomId));
  }

  /** Current settings authority for one immutable Account-and-Room target. */
  settingsFor(key: RoomActionPermissionsKey): RoomSettingsPermissions {
    this.revision();
    return this.settingsPermissions(
      this.contextForClient(this.matrix.clientFor(key.accountId), key.roomId),
    );
  }

  private settingsPermissions(
    context: PermissionContext | null,
  ): RoomSettingsPermissions {
    if (!context) {
      const unavailable = denied('roomPermission.joinToChangeSettings');
      return {
        name: unavailable,
        topic: unavailable,
        avatar: unavailable,
        joinRule: unavailable,
        history: unavailable,
        guestAccess: unavailable,
        serverAcl: unavailable,
        aliases: unavailable,
        upgrade: unavailable,
        encryption: unavailable,
        directory: unavailable,
        imagePack: unavailable,
        permissions: unavailable,
      };
    }
    const may = (type: EventType | string): boolean =>
      !!liveRoomState(context.room)?.maySendStateEvent(type, context.userId);
    const maySend = (
      type: EventType | string,
      reasonKey: RoomPermissionReasonKey,
    ): ActionAvailability => (may(type) ? ALLOWED : denied(reasonKey));
    return {
      name: maySend(EventType.RoomName, 'roomPermission.name'),
      topic: maySend(EventType.RoomTopic, 'roomPermission.topic'),
      avatar: maySend(EventType.RoomAvatar, 'roomPermission.avatar'),
      joinRule: maySend(EventType.RoomJoinRules, 'roomPermission.joinRule'),
      history: maySend(
        EventType.RoomHistoryVisibility,
        'roomPermission.history',
      ),
      guestAccess: maySend(
        EventType.RoomGuestAccess,
        'roomPermission.guestAccess',
      ),
      serverAcl: maySend(EventType.RoomServerAcl, 'roomPermission.serverAcl'),
      aliases: maySend(EventType.RoomCanonicalAlias, 'roomPermission.aliases'),
      upgrade: maySend(EventType.RoomTombstone, 'roomPermission.upgrade'),
      encryption: may(EventType.RoomEncryption)
        ? ALLOWED
        : denied('roomPermission.encryption'),
      directory: maySend(
        EventType.RoomCanonicalAlias,
        'roomPermission.directory',
      ),
      imagePack: maySend(IMAGE_PACK_EVENT_TYPE, 'roomPermission.imagePack'),
      permissions: maySend(
        EventType.RoomPowerLevels,
        'roomPermission.permissions',
      ),
    };
  }

  member(
    target: string | RoomActionPermissionsKey,
    targetUserId: string,
  ): MemberActionPermissions {
    const roomId = typeof target === 'string' ? target : target.roomId;
    const freshness =
      typeof target === 'string' ? this.freshness(roomId) : null;
    if (freshness) return this.deniedMember(freshness.reasonKey ?? UNAVAILABLE);
    const context =
      typeof target === 'string'
        ? this.context(roomId)
        : this.contextForClient(
            this.matrix.clientFor(target.accountId),
            target.roomId,
          );
    if (!context) {
      return this.deniedMember('roomPermission.joinToManageMembers');
    }
    const targetMember = context.room.getMember(targetUserId);
    const targetPower = targetMember?.powerLevel ?? 0;
    if (targetUserId === context.userId) {
      return this.deniedMember(
        'roomPermission.self',
        context.myPower,
        targetPower,
      );
    }
    if (!MANAGEABLE_MEMBERSHIPS.has(targetMember?.membership ?? '')) {
      return this.deniedMember(
        'roomPermission.memberLeft',
        context.myPower,
        targetPower,
      );
    }
    if (context.myPower <= targetPower) {
      return this.deniedMember(
        'roomPermission.lowerRoleOnly',
        context.myPower,
        targetPower,
      );
    }

    const state = liveRoomState(context.room);
    return {
      kick: state?.hasSufficientPowerLevelFor('kick', context.myPower)
        ? ALLOWED
        : denied('roomPermission.kick'),
      ban: state?.hasSufficientPowerLevelFor('ban', context.myPower)
        ? ALLOWED
        : denied('roomPermission.ban'),
      setPower: state?.maySendStateEvent(
        EventType.RoomPowerLevels,
        context.userId,
      )
        ? ALLOWED
        : denied('roomPermission.setPower'),
      myPower: context.myPower,
      targetPower,
    };
  }

  role(
    target: string | RoomActionPermissionsKey,
    targetUserId: string,
    newPower: number,
  ): ActionAvailability {
    const permissions = this.member(target, targetUserId);
    if (!permissions.setPower.available) {
      return permissions.setPower;
    }
    return newPower <= permissions.myPower
      ? ALLOWED
      : denied('roomPermission.roleAboveOwn');
  }

  unban(
    target: string | RoomActionPermissionsKey,
    targetUserId: string,
  ): ActionAvailability {
    const roomId = typeof target === 'string' ? target : target.roomId;
    const freshness =
      typeof target === 'string' ? this.freshness(roomId) : null;
    if (freshness) return freshness;
    const context =
      typeof target === 'string'
        ? this.context(roomId)
        : this.contextForClient(
            this.matrix.clientFor(target.accountId),
            target.roomId,
          );
    if (!context) {
      return denied('roomPermission.joinToManageBanned');
    }
    const targetMember = context.room.getMember(targetUserId);
    const targetPower = targetMember?.powerLevel ?? 0;
    if (targetMember?.membership !== KnownMembership.Ban) {
      return denied('roomPermission.notBanned');
    }
    if (context.myPower <= targetPower) {
      return denied('roomPermission.unbanLowerRoleOnly');
    }
    const state = liveRoomState(context.room);
    return state?.hasSufficientPowerLevelFor('kick', context.myPower) &&
      state.hasSufficientPowerLevelFor('ban', context.myPower)
      ? ALLOWED
      : denied('roomPermission.unban');
  }

  assert(availability: ActionAvailability): void {
    if (!availability.available) {
      throw new RoomActionPermissionError(availability);
    }
  }

  private roomPermissions(
    context: PermissionContext | null,
  ): RoomActionPermissions {
    if (!context) {
      const unavailable = denied('roomPermission.joinToUse');
      return { invite: unavailable, curateSpace: unavailable };
    }
    const state = liveRoomState(context.room);
    return {
      invite: state?.hasSufficientPowerLevelFor('invite', context.myPower)
        ? ALLOWED
        : denied('roomPermission.invite'),
      curateSpace: state?.maySendStateEvent(
        EventType.SpaceChild,
        context.userId,
      )
        ? ALLOWED
        : denied('roomPermission.curateSpace'),
    };
  }

  private freshness(roomId: string): ActionAvailability | null {
    return this.projectionState.availability('permissions', roomId) ===
      'coherent'
      ? null
      : denied(UNAVAILABLE);
  }

  private context(roomId: string): PermissionContext | null {
    this.revision();
    this.matrix.activeUserId();
    return this.contextForClient(this.readClient(), roomId);
  }

  private contextForClient(
    client: MatrixClient | null,
    roomId: string,
  ): PermissionContext | null {
    const room = client?.getRoom(roomId) ?? null;
    const userId = client?.getUserId() ?? null;
    if (!room || !userId || room.getMyMembership() !== KnownMembership.Join) {
      return null;
    }
    return {
      room,
      userId,
      myPower: room.getMember(userId)?.powerLevel ?? 0,
    };
  }

  private readClient(): MatrixClient | null {
    // The projection may still be detaching from the previous client during an account
    // switch or logout. Authorization reads must follow the Matrix service immediately;
    // using the bound listener client here would briefly expose stale account permissions.
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }

  private deniedMember(
    reasonKey: RoomPermissionReasonKey,
    myPower = 0,
    targetPower = 0,
  ): MemberActionPermissions {
    const unavailable = denied(reasonKey);
    return {
      kick: unavailable,
      ban: unavailable,
      setPower: unavailable,
      myPower,
      targetPower,
    };
  }
}
