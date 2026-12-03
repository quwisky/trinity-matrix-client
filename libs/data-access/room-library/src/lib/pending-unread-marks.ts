import { Injectable } from '@angular/core';
import {
  ClientEvent,
  RoomEvent,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import { Subject, type Observable } from 'rxjs';
import { type RoomSummary } from './room-library.service';
import { isMarkedUnread } from './room-projection';

interface PendingMark {
  readonly unread: boolean;
  /** The PUT has not resolved yet. */
  readonly writing: boolean;
}

interface ClientMarks {
  readonly byRoom: Map<string, PendingMark>;
  readonly onAccountData: (event: unknown, room: Room) => void;
  readonly onSync: () => void;
}

/**
 * Marked-unread writes shown before /sync confirms them, per client and room. A merged
 * mixed-account row writes to every account, so one room can be in flight on several.
 *
 * Each client's own account-data echo prunes its entries, so a mark made on an account
 * that no projection is showing is still forgotten once the server owns it again. A sync
 * also prunes a written mark the room already agrees with, or whose room is gone: neither
 * gets an echo.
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
    return this.marks.get(client)?.byRoom.get(roomId)?.unread;
  }

  /** Records a mark whose write is starting. */
  set(client: MatrixClient, roomId: string, unread: boolean): void {
    this.marksOf(client).byRoom.set(roomId, { unread, writing: true });
    this.changed.next({ client, roomId });
  }

  /**
   * The room's newest write, of `unread`, resolved. Its echo may already have landed, so a
   * room that shows the value now retires the mark at once, unless `afterEarlierWrite`: an
   * older write's echo can still arrive, and only an echo or a sync can retire it then.
   */
  written(
    client: MatrixClient,
    roomId: string,
    unread: boolean,
    afterEarlierWrite = false,
  ): void {
    const byRoom = this.marks.get(client)?.byRoom;
    if (byRoom?.get(roomId)?.unread !== unread) return;
    byRoom.set(roomId, { unread, writing: false });
    if (afterEarlierWrite) return;
    const room = client.getRoom(roomId);
    if (room && isMarkedUnread(room) === unread) this.delete(client, roomId);
  }

  /** Drops the room's mark, or only a mark of `unread` when given (a failed write's rollback). */
  delete(client: MatrixClient, roomId: string, unread?: boolean): void {
    const marks = this.marks.get(client);
    const pending = marks?.byRoom.get(roomId);
    if (!marks || !pending) return;
    if (unread !== undefined && pending.unread !== unread) return;
    marks.byRoom.delete(roomId);
    if (marks.byRoom.size === 0) {
      client.off(RoomEvent.AccountData, marks.onAccountData);
      client.off(ClientEvent.Sync, marks.onSync);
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

  private marksOf(client: MatrixClient): ClientMarks {
    const existing = this.marks.get(client);
    if (existing) return existing;
    const byRoom = new Map<string, PendingMark>();
    const marks: ClientMarks = {
      byRoom,
      onAccountData: (_event, room) => {
        const pending = byRoom.get(room.roomId);
        // A mark still being written can match an older write's echo; its own write settles it.
        if (
          pending &&
          !pending.writing &&
          isMarkedUnread(room) === pending.unread
        ) {
          this.delete(client, room.roomId);
        }
      },
      onSync: () => {
        for (const [roomId, pending] of [...byRoom]) {
          if (pending.writing) continue;
          const room = client.getRoom(roomId);
          if (!room || isMarkedUnread(room) === pending.unread) {
            this.delete(client, roomId);
          }
        }
      },
    };
    this.marks.set(client, marks);
    client.on(RoomEvent.AccountData, marks.onAccountData);
    client.on(ClientEvent.Sync, marks.onSync);
    return marks;
  }
}
