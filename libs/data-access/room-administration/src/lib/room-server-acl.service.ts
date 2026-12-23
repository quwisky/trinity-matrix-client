import { Injectable, inject } from '@angular/core';
import { EventType, type MatrixClient, type Room } from 'matrix-js-sdk';
import { Observable, defer, from, map, throwError } from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { liveRoomState } from '@trinity/util/matrix';
import { RoomActionPermissionsService } from './room-action-permissions.service';
import {
  recoverRoomAdministrationRequest,
  roomAdministrationInvalidInput,
  roomAdministrationNotSignedIn,
} from './room-administration-error';
import {
  isServerDenied,
  serverAclFromContent,
  serverAclRefusal,
  serverNameOfUserId,
  type CurrentRoomServerAcl,
  type RoomServerAcl,
  type ServerAclRefusal,
} from './room-server-acl';
import type { RoomSettingsTarget } from './room-settings.service';

const REFUSAL_MESSAGE_KEYS = {
  'invalid-entry': 'roomSettings.serverAcl.invalidEntry',
  'too-many-entries': 'roomSettings.serverAcl.tooManyEntries',
  'empty-allow': 'roomSettings.serverAcl.emptyAllow',
  'own-server-unknown': 'roomSettings.serverAcl.ownServerUnknown',
  'own-server-denied': 'roomSettings.serverAcl.ownServerBlocked',
} as const satisfies Record<ServerAclRefusal['reason'], string>;

/** The room's server ACL from synced state; a missing room reads like a room without one. */
export function roomServerAcl(room: Room | null): CurrentRoomServerAcl {
  const event = room
    ? liveRoomState(room)?.getStateEvents(EventType.RoomServerAcl, '')
    : null;
  return serverAclFromContent(event ? event.getContent() : undefined);
}

/**
 * Reads and writes which servers may take part in a room (`m.room.server_acl`). A wrong ACL
 * can shut a server out for good, so every write passes the checks in {@link refusal} here,
 * whatever the screen already checked.
 */
@Injectable({ providedIn: 'root' })
export class RoomServerAclService {
  private readonly matrix = inject(MatrixClientService);
  private readonly permissions = inject(RoomActionPermissionsService);

  current(target: RoomSettingsTarget): CurrentRoomServerAcl {
    return roomServerAcl(this.roomFor(this.clientFor(target), target));
  }

  /**
   * Why {@link setServerAcl} would refuse `acl`, or null when it would send it. Also null
   * while the Account is unavailable: that failure belongs to the write.
   */
  refusal(
    target: RoomSettingsTarget,
    acl: RoomServerAcl,
  ): ServerAclRefusal | null {
    const client = this.clientFor(target);
    if (!client) return null;
    // The lists a screen holds were cut short, so writing them would drop the rest.
    if (roomServerAcl(this.roomFor(client, target)).truncated) {
      return { reason: 'too-many-entries' };
    }
    return serverAclRefusal(acl, serverNameOfUserId(client.getUserId() ?? ''));
  }

  /**
   * The servers with joined members that may take part now and would be denied by `acl`,
   * so a screen can ask before shutting those members out. The own server is left out:
   * {@link setServerAcl} refuses to deny it.
   */
  memberServersNewlyDenied(
    target: RoomSettingsTarget,
    acl: RoomServerAcl,
  ): string[] {
    const client = this.clientFor(target);
    const room = this.roomFor(client, target);
    if (!client || !room) return [];
    const ownServer = serverNameOfUserId(client.getUserId() ?? '');
    const current = roomServerAcl(room);
    const memberServers = new Set(
      room
        .getJoinedMembers()
        .map((member) => serverNameOfUserId(member.userId))
        .filter((server): server is string => server !== null),
    );
    return [...memberServers].filter(
      (server) =>
        server !== ownServer &&
        // Lenient about who takes part today and strict about the draft, so a server that
        // any homeserver lets in now and any would shut out next is named.
        !isServerDenied(current, server, { allowIgnoresCase: true }) &&
        isServerDenied(acl, server),
    );
  }

  /**
   * Set which servers may take part in the room. Keys of the current event that this
   * client does not know are written back unchanged. Cold — runs on subscribe.
   */
  setServerAcl(
    target: RoomSettingsTarget,
    acl: RoomServerAcl,
  ): Observable<void> {
    return defer(() => {
      const client = this.clientFor(target);
      if (!client) {
        return throwError(() =>
          roomAdministrationNotSignedIn('set-server-acl'),
        );
      }
      this.permissions.assert(this.permissions.settingsFor(target).serverAcl);
      const refusal = this.refusal(target, acl);
      if (refusal) {
        return throwError(() =>
          roomAdministrationInvalidInput(
            'set-server-acl',
            `The server ACL was refused: ${refusal.reason}.`,
            REFUSAL_MESSAGE_KEYS[refusal.reason],
          ),
        );
      }
      return from(
        client.sendStateEvent(
          target.roomId,
          EventType.RoomServerAcl,
          {
            ...this.currentContent(client, target),
            allow: [...acl.allow],
            deny: [...acl.deny],
            allow_ip_literals: acl.allowIpLiterals,
          },
          '',
        ),
      ).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-server-acl'),
      );
    });
  }

  private currentContent(
    client: MatrixClient,
    target: RoomSettingsTarget,
  ): Record<string, unknown> {
    const room = this.roomFor(client, target);
    const content = (room ? liveRoomState(room) : undefined)
      ?.getStateEvents(EventType.RoomServerAcl, '')
      ?.getContent();
    return content && typeof content === 'object' ? { ...content } : {};
  }

  private clientFor(target: RoomSettingsTarget): MatrixClient | null {
    return this.matrix.clientFor(target.accountId);
  }

  private roomFor(
    client: MatrixClient | null,
    target: RoomSettingsTarget,
  ): Room | null {
    return client?.getRoom(target.roomId) ?? null;
  }
}
