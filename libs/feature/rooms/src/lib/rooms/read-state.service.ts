import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  RoomNotificationUpdateError,
  RoomNotificationsService,
  type RoomNotifyMode,
} from '@trinity/data-access/notifications';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { Observable, forkJoin } from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { RoomShellViewModel } from './room-shell-view-model';
import { ShellStatusService } from './shell-status.service';

/**
 * Read state and per-room notification level: marking read or unread, marking everything
 * read, and setting a room's notify mode.
 *
 * Depends only on the view model's `visibleRooms` and the two data-access services, so it
 * is a leaf — nothing else in the shell calls into it.
 */
@Injectable()
export class ReadStateService {
  private readonly vm = inject(RoomShellViewModel);
  private readonly translate = injectRoomsTranslate();
  private readonly status = inject(ShellStatusService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly roomNotifications = inject(RoomNotificationsService);
  private readonly destroyRef = inject(DestroyRef);

  /** Sidebar room ⋮ menu: apply a chosen notification level (all / mentions / mute). */
  onSetNotifyMode({
    roomId,
    mode,
    accountIds,
  }: {
    roomId: string;
    mode: RoomNotifyMode;
    accountIds: readonly string[];
  }): void {
    this.setNotifyMode(roomId, mode, accountIds);
  }

  /** Apply a notification level on every account joined to the row — a merged row shows one
   * menu, so muting it must actually mute the room everywhere it is contributing. */
  private setNotifyMode(
    roomId: string,
    mode: RoomNotifyMode,
    accountIds: readonly string[],
  ): void {
    const targets = this.exactAccounts(accountIds);
    if (targets.length === 0) {
      void this.status.showError(
        this.translate('rooms.shell.notifyFailedRoom'),
      );
      return;
    }
    this.roomNotifications
      .setModeForAccounts(roomId, mode, targets)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => {
          const message =
            error instanceof RoomNotificationUpdateError && error.restored
              ? this.translate('rooms.shell.notifyFailedRestored')
              : this.translate('rooms.shell.notifyFailedUnknown');
          void this.status.showError(message);
        },
      });
  }

  /** Mark a single room read (from its ⋮ menu); the badge clears via sync. Acked on the
   * row's own account, which in the mixed view need not be the active one. */
  onMarkRead({
    roomId,
    accountIds,
  }: {
    roomId: string;
    accountIds: readonly string[];
  }): void {
    if (this.exactAccounts(accountIds).length === 0) {
      void this.status.showError(this.translate('rooms.shell.markReadFailed'));
      return;
    }
    this.ackRead(roomId, accountIds)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.markReadFailed'),
          ),
      });
  }

  /**
   * Flag a room to come back to. Written on every account joined to the row for the same
   * reason {@link onMarkRead} acks all of them: a merged mixed-account row would otherwise
   * be flagged on one account and not the other, and the two would disagree.
   */
  onMarkUnread({
    roomId,
    accountIds,
  }: {
    roomId: string;
    accountIds: readonly string[];
  }): void {
    const targets = this.exactAccounts(accountIds);
    if (targets.length === 0) {
      void this.status.showError(
        this.translate('rooms.shell.markUnreadFailed'),
      );
      return;
    }
    forkJoin(
      targets.map((accountId) =>
        this.rooms.setMarkedUnread(roomId, true, accountId),
      ),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.markUnreadFailed'),
          ),
      });
  }

  /**
   * Ack a room on every account joined to it. A room both mixed accounts are in is ONE row
   * carrying the loudest unread of the two, so acking only one leaves a badge the user has
   * no way to clear.
   */
  private ackRead(
    roomId: string,
    accountIds: readonly string[],
  ): Observable<unknown> {
    const targets = this.exactAccounts(accountIds);
    return forkJoin(
      targets.map((accountId) => this.rooms.markRead(roomId, accountId)),
    );
  }

  /**
   * Mark the currently-visible unread rooms read (header action). Scoped to the sidebar's
   * rooms so it matches the button, and acked per owning account: in the mixed view the
   * button covers rooms of non-active accounts, which acking through the active client would
   * silently do nothing for.
   */
  onMarkAllRead(): void {
    const unread = this.vm.visibleRooms().filter((room) => room.hasUnread);
    if (unread.length === 0) {
      return;
    }
    // Every account joined to the row, as the ⋮ path does: a merged mixed-account row can be
    // flagged on the account that did NOT win the merge.
    forkJoin(unread.map((room) => this.ackRead(room.id, room.accountIds)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.markAllReadFailed'),
          ),
      });
  }

  private exactAccounts(accountIds: readonly string[]): readonly string[] {
    return [...new Set(accountIds)];
  }
}
