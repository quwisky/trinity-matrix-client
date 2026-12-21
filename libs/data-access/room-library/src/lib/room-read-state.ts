import { inject } from '@angular/core';
import {
  EventType,
  ReceiptType,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import {
  Observable,
  concatMap,
  defer,
  forkJoin,
  from,
  map,
  of,
  throwError,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { PrivacySettingsService } from '@trinity/platform-native';
import { isMarkedUnread } from './room-projection';
import { PendingUnreadMarks } from './pending-unread-marks';
import { notSignedInError } from '@trinity/util/matrix';

/**
 * Read receipts and the marked-unread flag, for {@link RoomLibraryService}. The service owns
 * this instance and passes how to find the client that owns a row and how to rebuild the rows.
 */
export class RoomReadState {
  private readonly matrix = inject(MatrixClientService);
  private readonly privacy = inject(PrivacySettingsService);
  private readonly marks = inject(PendingUnreadMarks);
  /** The last marked-unread write per client and room; the next one waits for it. */
  private readonly unreadWrites = new WeakMap<
    MatrixClient,
    Map<string, Promise<unknown>>
  >();

  constructor(
    private readonly clientOwning: (accountId?: string) => MatrixClient | null,
    private readonly refresh: () => void,
  ) {}

  /**
   * Mark a room read: ack its latest confirmed event with a read receipt and fully-read marker.
   * Cold; a no-op for an empty or unknown room. The client emits the receipt so
   * {@link RoomLibraryService.rooms} re-derives the badge.
   */
  markRead(roomId: string, accountId?: string): Observable<void> {
    return defer(() => {
      const client = this.clientOwning(accountId);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      const room = client.getRoom(roomId);
      const latest = newestConfirmed(room?.getLiveTimeline().getEvents() ?? []);
      // Clear the flag first, and unconditionally: an empty room returns early below, but a
      // room flagged unread and then marked read must stop being flagged either way.
      const latestId = latest?.getId();
      if (!latest || !latestId) {
        return this.clearMarkedUnreadOn(roomId, accountId);
      }
      // Honor the read-receipt privacy setting: when off, ack privately (`m.read.private`) so
      // the badge clears without telling other members. Keep in step with
      // TimelineService.markRead.
      const receiptType = this.privacy.sendReadReceipts()
        ? ReceiptType.Read
        : ReceiptType.ReadPrivate;
      // The row's count includes thread notifications, and the homeserver clears those only
      // for an unthreaded receipt at or after the reply, so ack the room's newest event.
      const reply = newestConfirmed(room?.getLastThread()?.events ?? []);
      const newest = reply && reply.getTs() > latest.getTs() ? reply : latest;
      return this.clearMarkedUnreadOn(roomId, accountId).pipe(
        concatMap(() =>
          forkJoin([
            from(client.setRoomReadMarkers(roomId, latestId)),
            from(client.sendReadReceipt(newest, receiptType, true)),
            // "Newest" goes by the sender's clock. A reply dated ahead of later messages
            // would leave those unread, so the main timeline is acked on its own as well.
            ...(newest === latest
              ? []
              : [from(client.sendReadReceipt(latest, receiptType))]),
          ]),
        ),
        map(() => void 0),
      );
    });
  }

  /**
   * Flag a room to come back to, or clear that flag (`m.marked_unread`, MSC2867).
   *
   * Room account data, so it syncs to other devices and interops with Element. The read
   * receipt is deliberately untouched: the flag says "I have seen this and still want it in
   * front of me", which a receipt cannot express. Clearing writes `{unread: false}` rather
   * than redacting, which is what other clients read back.
   *
   * Cold and finite like {@link RoomLibraryService.setFavourite}: the optimistic
   * {@link refresh} lands the change at once, the `RoomEvent.AccountData` listener covers the
   * echo, and a write failure rolls the overlay back.
   */
  setMarkedUnread(
    roomId: string,
    unread: boolean,
    accountId?: string,
  ): Observable<void> {
    return defer(() => {
      const client = this.clientOwning(accountId);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      // Shown before the server confirms: `setRoomAccountData` is a bare PUT with no local echo
      // and `Room.accountData` is only written from /sync, so a post-write refresh alone
      // re-reads the OLD value.
      this.marks.set(client, roomId, unread);
      // In order per room: a clear that overtook its mark would leave the server flagged.
      let writes = this.unreadWrites.get(client);
      if (!writes) {
        writes = new Map();
        this.unreadWrites.set(client, writes);
      }
      const roomWrites = writes;
      const earlier = roomWrites.get(roomId);
      const write = (earlier ?? Promise.resolve())
        .catch(() => undefined)
        .then(() =>
          client.setRoomAccountData(roomId, EventType.MarkedUnread, {
            unread,
          }),
        );
      roomWrites.set(roomId, write);
      // On the promise, not the returned stream: a caller can unsubscribe (forkJoin after
      // another account fails) and the PUT still lands. A newer queued write owns the mark.
      const latest = (): boolean => {
        if (roomWrites.get(roomId) !== write) return false;
        roomWrites.delete(roomId);
        return true;
      };
      void write.then(
        () => {
          if (latest()) {
            this.marks.written(client, roomId, unread, earlier !== undefined);
          }
        },
        () => {
          if (!latest()) return;
          this.marks.delete(client, roomId, unread); // put the row back
          this.refresh(); // now, not on the next rebuild: the user is waiting on this click
        },
      );
      return from(write).pipe(map(() => void 0));
    });
  }

  /**
   * Drop a room's marked-unread flag wherever it is actually set.
   *
   * Sweeps every signed-in account: a row merged from two mixed accounts can be flagged on
   * either, and clearing only the active one would leave the row reading as unread. Writes
   * nothing for an account that does not hold the flag, so it is cheap on every room open.
   */
  clearMarkedUnread(roomId: string): Observable<void> {
    return defer(() => {
      const clears = this.matrix
        .accountIds()
        .map((accountId) => this.clearMarkedUnreadOn(roomId, accountId));
      return clears.length
        ? forkJoin(clears).pipe(map(() => void 0))
        : of(void 0);
    });
  }

  /**
   * Drop the flag on ONE account, and only if it is actually set.
   *
   * The single definition of "clear the flag", shared by {@link clearMarkedUnread} and
   * {@link markRead} so the two cannot drift; checking first keeps it cheap on every room open.
   * Cold and finite: a failed clear reaches the owning workflow, which may suppress room-open
   * failures.
   */
  private clearMarkedUnreadOn(
    roomId: string,
    accountId?: string,
  ): Observable<void> {
    return defer(() => {
      const client = this.clientOwning(accountId);
      const room = client?.getRoom(roomId);
      // An in-flight mark is already on the row before its /sync echo lands. A pending false
      // is not trusted: off the active client nothing prunes it, and it could hide a new flag.
      return client &&
        room &&
        (this.marks.get(client, roomId) === true || isMarkedUnread(room))
        ? this.setMarkedUnread(roomId, false, accountId)
        : of(void 0);
    });
  }
}

/** The newest confirmed (non-local-echo) event; walks backward without copying the array. */
function newestConfirmed(
  events: readonly MatrixEvent[],
): MatrixEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (!events[i].status) return events[i];
  }
  return undefined;
}
