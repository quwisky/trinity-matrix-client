import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { DestroyRef, Injectable, inject, type Type } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PublicRoomsService } from '@trinity/data-access/discovery';
import {
  InviteBlockedError,
  RoomLibraryService,
  RoomReadinessService,
  SpacesService,
  SelectedRoomLibraryService,
  type RoomSummary,
} from '@trinity/data-access/room-library';
import {
  TrnAlertService,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import {
  matrixRequestErrorHandling,
  type MatrixRequestErrorHandling,
} from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import {
  injectRoomsTranslate,
  type RoomsTranslate,
} from '../shared/rooms-translator';
import { ReportService } from '../report/report.service';
import { UserPickerService } from '../user-picker/user-picker.service';
import { InviteHistoryNoteService } from '../shared/invite-history-note';
import type { PickedUser } from '../user-picker/user-picker.component';
import type {
  DirectoryJoin,
  RoomDirectoryComponent,
} from '../room-directory/room-directory.component';
import type {
  RoomSettingsComponent,
  RoomSettingsSection,
} from '../room-settings/room-settings.component';
import type { RoomSettingsResult } from '../room-settings/room-settings.models';
import type {
  ExportConversationComponent,
  ExportConversationResult,
} from '../export-conversation/export-conversation.component';
import { LazyPanelOpener } from './lazy-panel-opener';
import { RoomShellStore } from './room-shell-store';
import { RoomShellViewModel } from './room-shell-view-model';
import { RoomShellNavigationService } from './room-shell-navigation.service';
import { AccountRoutingService } from './account-routing.service';
import { ShellStatusService } from './shell-status.service';
import { EMPTY, filter, forkJoin, map, switchMap, type Observable } from 'rxjs';

/** The shared invite failure copy, naming an invitee who blocks invites. */
function inviteErrorHandling(
  name: string,
  translate: RoomsTranslate,
): MatrixRequestErrorHandling {
  const failure = matrixRequestErrorHandling(
    'invite user to room',
    translate,
    translate('rooms.shell.inviteFailed'),
  );
  return {
    ...failure,
    formatError: (error) =>
      error instanceof InviteBlockedError
        ? translate('rooms.shell.inviteBlocked', { name })
        : failure.formatError(error),
  };
}

/**
 * The life of a room: creating one, starting a DM, joining from the directory, inviting
 * people, opening its settings, and leaving.
 *
 * `invitePeople` lives here and is shared with `onInviteToSpace`: one helper, one owner.
 */
@Injectable()
export class RoomActionsService {
  private readonly store = inject(RoomShellStore);
  private readonly translate = injectRoomsTranslate();
  private readonly vm = inject(RoomShellViewModel);
  private readonly nav = inject(RoomShellNavigationService);
  private readonly routing = inject(AccountRoutingService);
  private readonly status = inject(ShellStatusService);
  private readonly matrix = inject(MatrixClientService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly roomReadiness = inject(RoomReadinessService);
  private readonly spaces = inject(SpacesService);
  private readonly publicRooms = inject(PublicRoomsService);
  private readonly selected = inject(SelectedRoomLibraryService);
  private readonly userPicker = inject(UserPickerService);
  private readonly historyNotes = inject(InviteHistoryNoteService);
  private readonly alert = inject(TrnAlertService);
  private readonly dialog = inject(TrnSurfaceService);
  private readonly reports = inject(ReportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly panels = new LazyPanelOpener(this.destroyRef, (message) =>
    this.status.showError(message),
  );

  /** Sidebar room ⋮ menu "Leave room": confirm, then leave the room entirely — on the
   * account that owns the row. Leaving is irreversible for a private room, so it must
   * never fall through to the active account just because the row belongs to another. */
  onLeaveRoom({
    roomId,
    accountId,
  }: {
    roomId: string;
    accountId: string;
  }): void {
    const name =
      this.vm.visibleRooms().find((r) => r.id === roomId)?.name ??
      this.translate('rooms.shell.thisRoom');
    // Leaving is per-account and irreversible, so never fan it out the way the idempotent
    // actions are — name the account instead, since a merged row represents two memberships.
    const message =
      this.selected.view().mode === 'mixed'
        ? this.translate('rooms.shell.leaveRoomMessageAs', {
            name,
            account: this.routing.accountLabel(accountId),
          })
        : this.translate('rooms.shell.leaveRoomMessage', { name });
    this.alert
      .confirm$({
        cancelText: this.translate('rooms.shell.cancel'),
        header: this.translate('rooms.shell.leaveRoom'),
        message,
        confirmText: this.translate('rooms.shell.leave'),
        variant: 'danger',
      })
      .pipe(
        filter(Boolean),
        switchMap(() => this.rooms.leave(roomId, accountId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        // The room drops from the sidebar via sync. If it was the open one, tear the
        // room panes down (mirroring ngOnDestroy / onSelectRoom) so the timeline,
        // threads, and pinned projections stop listening on a room we just left.
        next: () => {
          const leftAccountId = accountId;
          if (
            this.store.activeAccountId() === leftAccountId &&
            this.store.activeRoomId() === roomId
          ) {
            this.nav.clearOpenRoom();
          }
        },
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.leaveRoomFailed'),
          ),
      });
  }

  /** Room menus "Report room": report as the row's account; leaving from the follow-up closes it. */
  onReportRoom(target: { roomId: string; accountId: string }): void {
    const accountLabel =
      this.selected.view().mode === 'mixed'
        ? this.routing.accountLabel(target.accountId)
        : undefined;
    this.reports
      .reportRoom$(target, accountLabel ? { accountLabel } : {})
      .pipe(
        filter((outcome) => outcome === 'left'),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        if (
          this.store.activeAccountId() === target.accountId &&
          this.store.activeRoomId() === target.roomId
        ) {
          this.nav.clearOpenRoom();
        }
      });
  }

  /** Open-room header "Report room". */
  onReportActiveRoom(): void {
    const roomId = this.store.activeRoomId();
    const accountId = this.store.activeAccountId();
    if (roomId && accountId) this.onReportRoom({ roomId, accountId });
  }

  /** Apply a favourite change once per Account represented by the selected row. */
  onToggleFavourite(room: RoomSummary): void {
    this.runForAccounts(
      room.accountIds,
      (accountId) =>
        this.rooms.setFavourite(room.id, !room.favourite, accountId),
      this.translate('rooms.shell.favouriteFailed'),
    );
  }

  /** Apply a low-priority change once per Account represented by the selected row. */
  onToggleLowPriority(room: RoomSummary): void {
    this.runForAccounts(
      room.accountIds,
      (accountId) =>
        this.rooms.setLowPriority(room.id, !room.lowPriority, accountId),
      this.translate('rooms.shell.priorityFailed'),
    );
  }

  private runForAccounts(
    accountIds: readonly string[],
    command: (accountId: string) => Observable<void>,
    errorMessage: string,
  ): void {
    const exactAccountIds = [...new Set(accountIds)];
    if (exactAccountIds.length === 0) {
      void this.status.showError(errorMessage);
      return;
    }
    forkJoin(exactAccountIds.map(command))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => void this.status.showError(errorMessage) });
  }

  /** Home "+": choose between creating a room, exploring the directory, and a DM. */
  onNewChat(anchor?: HTMLElement): void {
    this.dialog.openActions(
      {
        header: this.translate('rooms.shell.newMessage'),
        buttons: [
          {
            text: this.translate('rooms.shell.createRoom'),
            handler: () => void this.onCreateRoom(),
          },
          {
            text: this.translate('rooms.shell.explorePublicRooms'),
            handler: () => this.onExploreRooms(),
          },
          {
            text: this.translate('rooms.shell.startDm'),
            handler: () => this.onStartDm(),
          },
          {
            text: this.translate('rooms.shell.cancel'),
            role: 'cancel',
          },
        ],
      },
      { anchor },
    );
  }

  /** Browse the public directory; open a room — or select a space — joined from it. */
  onExploreRooms(): void {
    const accountId = this.store.activeAccountId();
    if (!accountId) return;
    void this.panels.open(
      () => import('../room-directory/room-directory.component'),
      this.translate('rooms.shell.directoryLoadFailed'),
      () => this.store.activeAccountId() === accountId,
      ({ RoomDirectoryComponent }) =>
        this.showRoomDirectory(RoomDirectoryComponent, accountId),
    );
  }

  private showRoomDirectory(
    RoomDirectoryComponent: Type<RoomDirectoryComponent>,
    accountId: string,
  ): void {
    this.dialog
      .openAndWait$<DirectoryJoin | null>(RoomDirectoryComponent, {
        autoFocus: '[data-autofocus]',
        inputs: { accountId },
      })
      .pipe(
        filter((joined): joined is DirectoryJoin => joined !== null),
        switchMap((joined) => {
          // The join endpoint can close the dialog before /sync publishes the Room, and
          // Workspace rejects an unavailable destination, so wait for readiness before
          // selecting the new Room or Space.
          return this.roomReadiness
            .waitForRoom(joined.accountId, joined.roomId)
            .pipe(map(() => joined));
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (joined) => {
          if (joined.isSpace) {
            // A joined space lands in the rail — select it there.
            this.nav.onSelectSpace({
              spaceId: joined.roomId,
              accountId: joined.accountId,
            });
          } else {
            // A joined public room is a spaceless non-DM, so it lives in the Rooms view
            // (Home shows DMs only) — select both coordinates in one Workspace command.
            this.nav.onSelectRoomInScope(
              { roomId: joined.roomId, accountId: joined.accountId },
              { kind: 'rooms' },
            );
          }
        },
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.joinedNotReady'),
          ),
      });
  }

  /**
   * Join a linked room, then open it: the successor from the tombstone banner, or a
   * predecessor/successor chosen in Room settings › Advanced (for the Account that opened them).
   */
  onGoToUpgradedRoom(
    roomId: string,
    accountId: string | null = this.store.activeAccountId(),
  ): void {
    if (!accountId) return;
    this.status.error.set(null);
    runWithBusy(
      this.publicRooms.join(accountId, roomId),
      this.status,
      matrixRequestErrorHandling(
        'join upgraded room',
        this.translate,
        this.translate('rooms.shell.joinFailed'),
      ),
    ).subscribe((joinedId) => {
      // Surface the successor in the sidebar (Home shows DMs only) so it isn't
      // opened-but-invisible, mirroring onExploreRooms.
      this.nav.onSelectRoomInScope(
        { roomId: joinedId, accountId },
        { kind: 'rooms' },
      );
    });
  }

  /** Prompt for a name, create a standalone encrypted room, then select it. */
  onCreateRoom(): void {
    this.status.error.set(null);
    const accountId = this.store.activeAccountId();
    if (!accountId) return;
    this.alert
      .prompt$({
        cancelText: this.translate('rooms.shell.cancel'),
        header: this.translate('rooms.shell.createRoom'),
        message: this.translate('rooms.shell.createRoomNote'),
        placeholder: this.translate('rooms.shell.roomName'),
        confirmText: this.translate('rooms.shell.create'),
        maxLength: 100,
      })
      .pipe(
        filter((name): name is string => name !== null),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((name) => this.applyCreateRoom(name, accountId));
  }

  /** Pick a user (MXID or directory), open/reuse a DM with them, then select it. */
  onStartDm(): void {
    this.status.error.set(null);
    // The DM is created as the active Account, so one that replaced the requester while the
    // picker was open must not get it.
    const accountId = this.store.activeAccountId();
    if (!accountId) return;
    this.userPicker
      .pick$({
        title: this.translate('rooms.shell.startDm'),
        confirmLabel: this.translate('rooms.shell.message'),
      })
      .pipe(
        filter((userId): userId is string => Boolean(userId)),
        switchMap((userId) => {
          if (!this.stillActive(accountId)) {
            void this.status.showError(
              this.translate('rooms.shell.dmAccountSwitched'),
            );
            return EMPTY;
          }
          return runWithBusy(
            this.rooms.createDirectMessage(userId),
            this.status,
          ).pipe(map((roomId) => ({ roomId, accountId })));
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(({ roomId, accountId }) =>
        this.nav.onSelectRoom({ roomId, accountId }),
      );
  }

  /** Open-room header: invite a user to the active room. */
  onInviteToRoom(): void {
    const roomId = this.store.activeRoomId();
    if (roomId && this.vm.roomInvitePermission().available) {
      this.invitePeople(
        roomId,
        this.vm.activeRoom()?.name ?? this.translate('rooms.shell.thisRoom'),
      );
    }
  }

  /** Space sidebar: invite a user to the active space. */
  onInviteToSpace(): void {
    const spaceId = this.store.activeSpaceId();
    if (spaceId && this.vm.spaceInvitePermission().available) {
      this.invitePeople(spaceId, this.vm.activeSpaceName());
    }
  }

  private applyCreateRoom(name: string, accountId: string): void {
    if (!name.trim()) {
      return; // empty name — dismiss without creating
    }
    // The room is created as the active Account, so one that replaced the requester while the
    // prompt was open must not get it.
    if (!this.stillActive(accountId)) {
      void this.status.showError(
        this.translate('rooms.shell.roomAccountSwitched'),
      );
      return;
    }
    runWithBusy(this.rooms.createRoom({ name }), this.status).subscribe(
      (roomId) => this.nav.onSelectRoom({ roomId, accountId }),
    );
  }

  /**
   * Whether actions still run as `accountId`. The shown Account follows the client's active
   * one a moment later, so a switch that has started is caught by reading both.
   */
  private stillActive(accountId: string): boolean {
    return (
      accountId === this.store.activeAccountId() &&
      accountId === this.matrix.activeUserId()
    );
  }

  /** Shared invite flow for a room or space: pick a user, invite, then toast. */
  private invitePeople(roomId: string, label: string): void {
    this.status.error.set(null);
    // Pinned now: the picker outlives an Account switch, and the invite must go out as the
    // Account it was opened for.
    const accountId = this.store.activeAccountId();
    if (!accountId) return;
    const target = { accountId, roomId };
    this.userPicker
      .pickUser$({
        title: this.translate('rooms.shell.inviteTo', {
          name: label,
        }),
        confirmLabel: this.translate('rooms.shell.invite'),
        note: this.historyNotes.noteFor(target),
      })
      .pipe(
        filter((picked): picked is PickedUser => picked !== null),
        switchMap((picked) =>
          runWithBusy(
            this.rooms.inviteUser(target, picked.userId),
            this.status,
            inviteErrorHandling(
              picked.displayName ?? picked.userId,
              this.translate,
            ),
          ).pipe(map(() => picked.userId)),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((userId) =>
        this.status.showSuccess(
          this.translate('rooms.shell.invitationSent', { userId }),
        ),
      );
  }

  /** Header "Room settings": open one immutable Account-and-Room settings lifetime. */
  onOpenRoomSettings(initialSection?: RoomSettingsSection): void {
    const room = this.vm.activeRoom();
    const accountId = this.store.activeAccountId();
    if (!room || !accountId) {
      return;
    }
    // "Members of this space can join" needs the spaces the room actually sits in — read
    // from the space children, never from the room's own m.space.parent, which
    // removeRoomFromSpace leaves behind on purpose.
    const parentSpaces = this.spaces.parentSpaceIds(room.id).map((id) => ({
      id,
      name: this.vm.railSpaces().find((s) => s.id === id)?.name ?? id,
    }));
    void this.panels.open(
      () => import('../room-settings/room-settings.component'),
      this.translate('rooms.shell.roomSettingsLoadFailed'),
      () =>
        this.store.activeAccountId() === accountId &&
        this.vm.activeRoom()?.id === room.id,
      ({ RoomSettingsComponent }) =>
        this.dialog
          .openAndWait$<RoomSettingsResult, RoomSettingsComponent>(
            RoomSettingsComponent,
            {
              ariaLabel: this.translate('rooms.shell.roomSettings'),
              autoFocus: '[data-autofocus]',
              dismissGuard: (component) =>
                component?.requestExternalDismiss() ?? true,
              inputs: {
                accountId,
                roomId: room.id,
                roomDisplayName: room.name,
                direct: room.directUserId !== undefined,
                parentSpaces,
                ...(initialSection && { initialSection }),
              },
            },
          )
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((result) => {
            if (result)
              this.onGoToUpgradedRoom(result.roomId, result.accountId);
          }),
    );
  }

  /** Header "Export conversation": write the open room's messages to a file. */
  onExportConversation(): void {
    const room = this.vm.activeRoom();
    const accountId = this.store.activeAccountId();
    if (!room || !accountId) {
      return;
    }
    void this.panels.open(
      () => import('../export-conversation/export-conversation.component'),
      this.translate('rooms.shell.exportLoadFailed'),
      () =>
        this.store.activeAccountId() === accountId &&
        this.vm.activeRoom()?.id === room.id,
      ({ ExportConversationComponent }) =>
        this.dialog
          .openAndWait$<ExportConversationResult, ExportConversationComponent>(
            ExportConversationComponent,
            {
              autoFocus: '[data-autofocus]',
              inputs: {
                accountId,
                roomId: room.id,
                roomName: room.name,
                encrypted: room.encrypted,
              },
            },
          )
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((result) => {
            if (!result) return;
            this.status.showSuccess(
              this.translate(
                result.truncated
                  ? 'rooms.shell.exportedNewest'
                  : 'rooms.shell.exported',
                { count: result.messages },
              ),
            );
          }),
    );
  }
}
