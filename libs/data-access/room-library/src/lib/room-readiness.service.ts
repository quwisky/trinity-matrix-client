import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { KeyedError } from '@trinity/util/matrix';
import {
  ClientEvent,
  KnownMembership,
  RoomEvent,
  SyncState,
} from 'matrix-js-sdk';
import {
  Observable,
  TimeoutError,
  catchError,
  defer,
  of,
  throwError,
  timeout,
} from 'rxjs';

export const ROOM_READINESS_TIMEOUT_MS = 15_000;

export type RoomReadinessFailure =
  'account-unavailable' | 'sync-stopped' | 'timed-out';

/** English for logs, and the `rooms` key the shell shows, for each failure. */
const FAILURE_TEXT: Record<
  RoomReadinessFailure,
  readonly [message: string, messageKey: string]
> = {
  'account-unavailable': [
    'This account is no longer available.',
    'rooms.shell.accountGone',
  ],
  'sync-stopped': [
    "Trinity Chat isn't syncing right now, so the room can't be opened yet. Check your connection and try again.",
    'rooms.shell.roomSyncStopped',
  ],
  'timed-out': [
    'The room is taking longer than usual to appear. It will show up in your list once it has synced.',
    'rooms.shell.roomSyncTimedOut',
  ],
};

/** Safe operational failure metadata for a finite Room readiness barrier. */
export class RoomReadinessError extends KeyedError {
  override readonly name = 'RoomReadinessError';

  constructor(readonly failure: RoomReadinessFailure) {
    super(...FAILURE_TEXT[failure]);
  }
}

/** Finite readiness barriers for post-write Room Library navigation. */
@Injectable({ providedIn: 'root' })
export class RoomReadinessService {
  private readonly matrix = inject(MatrixClientService);

  /**
   * Wait until one exact Room is in its Account's synced SDK graph, joined. Cold and finite.
   *
   * Create/join endpoints can resolve before `/sync` publishes the Room, and a Room the store
   * already held (left earlier, or invited) keeps that membership until `/sync` brings the
   * join; a Workspace command must not focus it until Timeline can attach to that same live
   * object. Listeners are installed before the second read to close the event-between-checks
   * race; cancellation detaches them.
   */
  waitForRoom(accountId: string, roomId: string): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => new RoomReadinessError('account-unavailable'));
      }
      const joined = (): boolean =>
        client.getRoom(roomId)?.getMyMembership() === KnownMembership.Join;
      if (joined()) {
        return of(void 0);
      }
      return new Observable<void>((subscriber) => {
        const onRoom = (): void => {
          if (!joined()) return;
          subscriber.next();
          subscriber.complete();
        };
        const onSync = (state: SyncState): void => {
          if (state === SyncState.Stopped) {
            subscriber.error(new RoomReadinessError('sync-stopped'));
          }
        };
        client.on(ClientEvent.Room, onRoom);
        client.on(RoomEvent.MyMembership, onRoom);
        client.on(ClientEvent.Sync, onSync);
        onRoom();
        return () => {
          client.off(ClientEvent.Room, onRoom);
          client.off(RoomEvent.MyMembership, onRoom);
          client.off(ClientEvent.Sync, onSync);
        };
      }).pipe(
        timeout({ first: ROOM_READINESS_TIMEOUT_MS }),
        catchError((error: unknown) =>
          error instanceof TimeoutError
            ? throwError(() => new RoomReadinessError('timed-out'))
            : throwError(() => error),
        ),
      );
    });
  }
}
