import { inject } from '@angular/core';
import {
  HistoryVisibility,
  MatrixError,
  Preset,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  defer,
  from,
  map,
  of,
  switchMap,
  throwError,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  isValidUserId,
  roomEncryptionInitialState,
  notSignedInError,
  accountUnavailableError,
  KeyedError,
} from '@trinity/util/matrix';
import {
  ROOM_LIBRARY_GOVERNANCE_POLICY,
  assertRoomLibraryGovernance,
  type RoomLibraryGovernanceKey,
} from './room-library-governance-policy';
import {
  addToDirectMap,
  createEncryptedRoom,
  existingDirectRoom,
} from './direct-rooms';

/** Fields a {@link RoomCommands.createRoom} call accepts. */
export interface CreateRoomOptions {
  name: string;
  topic?: string;
  /** Public (discoverable + publicly joinable) vs the default invite-only room. */
  isPublic?: boolean;
}

/** The invitee blocks invites (MSC4380), so the invite was refused. Carries no user copy. */
export class InviteBlockedError extends Error {
  constructor(readonly userId: string) {
    super('M_INVITE_BLOCKED');
    this.name = 'InviteBlockedError';
  }
}

const INVITE_BLOCKED_ERRCODES = new Set([
  'M_INVITE_BLOCKED',
  'ORG.MATRIX.MSC4155.INVITE_BLOCKED',
]);

function isInviteBlocked(error: unknown): boolean {
  return (
    error instanceof MatrixError &&
    INVITE_BLOCKED_ERRCODES.has(error.errcode ?? '')
  );
}

/**
 * Which earlier messages an invitee will be able to read in an encrypted room: everything the
 * room shares (when the inviter's device can share it), or only from their invite or join on.
 */
export type InviteHistory = 'shared' | 'from-invite' | 'from-join';

/** Room creation and invites, for {@link RoomLibraryService}, which owns this instance. */
export class RoomCommands {
  private readonly matrix = inject(MatrixClientService);
  private readonly governance = inject(ROOM_LIBRARY_GOVERNANCE_POLICY);

  /**
   * Create a standalone (not space-linked) E2EE room and resolve its room id. Like
   * {@link SpacesService.createRoomInSpace} it carries `m.room.encryption` (Megolm) in its
   * `initial_state`, so it is encrypted from the first event. It surfaces in
   * {@link RoomLibraryService.rooms} once the client syncs it. Cold.
   */
  createRoom(options: CreateRoomOptions): Observable<string> {
    return defer(() => {
      if (!this.matrix.isInitialized) {
        return throwError(() => notSignedInError());
      }
      return createEncryptedRoom(this.matrix.instance, options);
    });
  }

  /** Create an encrypted Room on one immutable Account, independent of later activation. */
  createRoomFor(
    accountId: string,
    options: CreateRoomOptions,
  ): Observable<string> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => accountUnavailableError());
      }
      return createEncryptedRoom(client, options);
    });
  }

  /**
   * Open (or reuse) a 1:1 direct message with `userId` and resolve its room id.
   *
   * A DM that `m.direct` records with this user and that we have not left is reused, so
   * repeated "message" actions don't spawn duplicates. Otherwise a new invite-only, encrypted
   * room is created (`is_direct`, `trusted_private_chat` preset, the user invited, Megolm
   * enabled) and registered in `m.direct` so both ends and future reuse treat it as a DM.
   * Rejects when `userId` isn't a valid MXID. Cold.
   */
  createDirectMessage(userId: string): Observable<string> {
    return defer(() => {
      if (!isValidUserId(userId)) {
        return throwError(
          () =>
            new KeyedError(
              `Invalid user id: ${userId}`,
              'rooms.shell.invalidUserId',
              { userId },
            ),
        );
      }
      const client = this.matrix.instance;
      const existing = existingDirectRoom(client, userId);
      if (existing) {
        return of(existing);
      }
      return from(
        client.createRoom({
          is_direct: true,
          invite: [userId],
          preset: Preset.TrustedPrivateChat,
          initial_state: [roomEncryptionInitialState()],
        }),
      ).pipe(
        switchMap((res) =>
          addToDirectMap(client, userId, res.room_id).pipe(
            map(() => res.room_id),
          ),
        ),
      );
    });
  }

  /**
   * Invite `userId` to `roomId`, a room or a space alike. Rejects when `userId` isn't a valid
   * MXID. Cold.
   */
  inviteUser(
    target: string | RoomLibraryGovernanceKey,
    userId: string,
  ): Observable<void> {
    return defer(() => {
      if (!isValidUserId(userId)) {
        return throwError(
          () =>
            new KeyedError(
              `Invalid user id: ${userId}`,
              'rooms.shell.invalidUserId',
              { userId },
            ),
        );
      }
      const client = this.clientForTarget(target);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      const accountId = client.getUserId();
      if (!accountId) return throwError(() => notSignedInError());
      const roomId = typeof target === 'string' ? target : target.roomId;
      assertRoomLibraryGovernance(
        this.governance.authorize({ accountId, roomId }, 'invite'),
      );
      return from(client.invite(roomId, userId)).pipe(
        map(() => void 0),
        catchError((error: unknown) =>
          throwError(() =>
            isInviteBlocked(error) ? new InviteBlockedError(userId) : error,
          ),
        ),
      );
    });
  }

  /**
   * What someone invited to `target` now will be able to read, or null for an unencrypted or
   * unknown room. A synchronous read for the invite dialog's note.
   */
  inviteHistory(
    target: string | RoomLibraryGovernanceKey,
  ): InviteHistory | null {
    const roomId = typeof target === 'string' ? target : target.roomId;
    const room = this.clientForTarget(target)?.getRoom(roomId);
    if (!room?.hasEncryptionStateEvent()) return null;
    switch (room.getHistoryVisibility()) {
      case HistoryVisibility.Invited:
        return 'from-invite';
      case HistoryVisibility.Joined:
        return 'from-join';
      default:
        return 'shared';
    }
  }

  /** The active client for a bare room id, else the key's exact account. */
  private clientForTarget(
    target: string | RoomLibraryGovernanceKey,
  ): MatrixClient | null {
    if (typeof target !== 'string')
      return this.matrix.clientFor(target.accountId);
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }
}
