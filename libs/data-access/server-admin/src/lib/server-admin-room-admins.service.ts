import { Injectable, inject } from '@angular/core';
import { injectNameCollator } from '@trinity/runtime/i18n';
import { timeoutSignal } from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  concatMap,
  map,
  of,
  throwError,
  timeout,
} from 'rxjs';
import { READ_TIMEOUT_MS } from './admin-request';
import { notSent } from './not-sent';
import { toRoomAdmins, type RoomAdmins } from './room-admins.model';
import {
  ChangeNotConfirmedError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';

export interface MadeAdmin {
  readonly outcome: 'made' | 'not-in-room' | 'nobody-left' | 'not-made';
  /** The room as last read. */
  readonly admins: RoomAdmins;
}

/** Who the admins of a room are, and making a member one. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminRoomAdminsService {
  private readonly requests = inject(ServerAdminRequests);
  private readonly nameCollator = injectNameCollator();

  /** Reads the room's whole state, which is large for a room with many members. */
  admins(accountId: string, roomId: string): Observable<RoomAdmins> {
    return this.requests
      .get<{ readonly state?: unknown }>(accountId, `${roomPath(roomId)}/state`)
      .pipe(
        map(({ state }) => {
          if (!Array.isArray(state)) throw new ServerAdminError('unsupported');
          return toRoomAdmins(accountId, roomId, state, this.nameCollator());
        }),
      );
  }

  /**
   * Fails with a ChangeNotSentError when the room could not be read first, and with a
   * {@link ChangeNotConfirmedError} when it could not be read again afterwards. Gives up after a
   * time, unlike other writes, because Tuwunel before 2.1 may never answer; the change may be
   * made all the same.
   */
  makeAdmin(
    accountId: string,
    roomId: string,
    userId: string,
  ): Observable<MadeAdmin> {
    return this.admins(accountId, roomId).pipe(
      catchError(notSent),
      concatMap((admins) => {
        // Never send it for anyone but a joined member of the own server: for others Tuwunel
        // before 2.1 doesn't answer, and nobody can use the room until the server restarts.
        // Newer ones invite an outsider and give them the power.
        const outcome = outcomeWithoutSending(admins, userId);
        return outcome
          ? of({ outcome, admins })
          : this.sendAndConfirm(accountId, roomId, userId);
      }),
    );
  }

  private sendAndConfirm(
    accountId: string,
    roomId: string,
    userId: string,
  ): Observable<MadeAdmin> {
    return this.requests
      .send(
        accountId,
        'POST',
        `${roomPath(roomId)}/make_room_admin`,
        { user_id: userId },
        // Runs from now, so the request is dropped, also one a token renewal held back: sent later,
        // the person could have left the room.
        { abortSignal: timeoutSignal(READ_TIMEOUT_MS) },
      )
      .pipe(
        // The signal doesn't end the wait for a token, so this stops it.
        timeout(READ_TIMEOUT_MS),
        concatMap(() =>
          this.admins(accountId, roomId).pipe(
            catchError(() => throwError(() => new ChangeNotConfirmedError())),
          ),
        ),
        map((admins) => ({
          outcome: includes(admins.admins, userId) ? 'made' : 'not-made',
          admins,
        })),
      );
  }
}

/** Null when the request may be sent. */
function outcomeWithoutSending(
  { admins, candidates, handover }: RoomAdmins,
  userId: string,
): MadeAdmin['outcome'] | null {
  const localMembers = [...admins, ...candidates].filter(
    ({ isInRoom, isLocal }) => isInRoom && isLocal,
  );
  if (!includes(localMembers, userId)) return 'not-in-room';
  if (includes(admins, userId)) return 'made';
  return handover.kind === 'possible' ? null : 'nobody-left';
}

function includes(people: RoomAdmins['admins'], userId: string): boolean {
  return people.some((person) => person.userId === userId);
}

function roomPath(roomId: string): string {
  return `/v1/rooms/${encodeURIComponent(roomId)}`;
}
