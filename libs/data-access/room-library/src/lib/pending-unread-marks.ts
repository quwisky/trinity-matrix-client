import { Injectable } from '@angular/core';
import { RoomEvent, type MatrixClient, type Room } from 'matrix-js-sdk';
import { Subject, type Observable } from 'rxjs';
import { type RoomSummary } from './room-library.service';
import { isMarkedUnread } from './room-projection';

interface ClientMarks {
  readonly byRoom: Map<string, boolean>;
  readonly onAccountData: (event: unknown, room: Room) => void;
}

/**
 * Marked-unread writes shown before /sync confirms them, per client and room. A merged
 * mixed-account row writes to every account, so one room can be in flight on several.
 *
 * Each client's own account-data echo prunes its entries, so a mark made on an account
 * that no projection is showing is still forgotten once the server owns it again.
 */
@Injectable({ providedIn: 'root' })
export class PendingUnreadMarks {
  private readonly marks = new WeakMap<MatrixClient, ClientMarks>();
  private readonly changed = new Subject<{
    client: MatrixClient;
    roomId: string;
  }>();

  /** Emits the client and room whose pending mark was set or removed. */
  readonly changes: Observable<{ client: MatrixClient; roomId: string }> =
    this.changed.asObservable();

  get(client: MatrixClient, roomId: string): boolean | undefined {
    return this.marks.get(client)?.byRoom.get(roomId);
  }

  /** Records the mark and prunes it once this client's /sync shows the same value. */
  set(client: MatrixClient, roomId: string, unread: boolean): void {
    let marks = this.marks.get(client);
    if (!marks) {
      const byRoom = new Map<string, boolean>();
      const onAccountData = (_event: unknown, room: Room): void => {
        const pending = byRoom.get(room.roomId);
        if (pending !== undefined && isMarkedUnread(room) === pending) {
          this.delete(client, room.roomId);
        }
      };
      marks = { byRoom, onAccountData };
      this.marks.set(client, marks);
      client.on(RoomEvent.AccountData, onAccountData);
    }
    marks.byRoom.set(roomId, unread);
    this.changed.next({ client, roomId });
  }

  delete(client: MatrixClient, roomId: string): void {
    const marks = this.marks.get(client);
    if (!marks?.byRoom.delete(roomId)) return;
    if (marks.byRoom.size === 0) {
      client.off(RoomEvent.AccountData, marks.onAccountData);
      this.marks.delete(client);
    }
    this.changed.next({ client, roomId });
  }

  /** The summary with this client's pending mark applied; pure, prunes nothing. */
  overlay(client: MatrixClient, summary: RoomSummary): RoomSummary {
    const pending = this.get(client, summary.id);
    if (pending === undefined || pending === summary.markedUnread) {
      return summary;
    }
    return {
      ...summary,
      markedUnread: pending,
      hasUnread: summary.unreadCount > 0 || pending,
    };
  }
}
