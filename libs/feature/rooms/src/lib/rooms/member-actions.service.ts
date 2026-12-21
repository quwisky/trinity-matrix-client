import {
  DestroyRef,
  Injectable,
  Injector,
  computed,
  inject,
  type Type,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { filter, take, takeUntil } from 'rxjs';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import {
  RoomMembersService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { runWithBusy } from '@trinity/util/ui';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import type { MemberInfoComponent } from '../member-info/member-info.component';
import { type ExactRoomSelection } from '../shared/exact-selection';
import {
  UserCardComponent,
  type UserCardResult,
} from '../user-card/user-card.component';
import { LazyPanelOpener } from './lazy-panel-opener';
import { RoomShellStore } from './room-shell-store';
import { RoomShellNavigationService } from './room-shell-navigation.service';
import { ShellStatusService } from './shell-status.service';

/**
 * Everything that starts from a person: the member list, a member's info, the user card,
 * and opening a DM with them. One lifecycle owner for those flows.
 */
@Injectable()
export class MemberActionsService {
  private readonly store = inject(RoomShellStore);
  private readonly translate = injectRoomsTranslate();
  private readonly nav = inject(RoomShellNavigationService);
  private readonly status = inject(ShellStatusService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly roomMembers = inject(RoomMembersService);
  private readonly identity = inject(IdentityService);
  private readonly dialog = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly panels = new LazyPanelOpener(this.destroyRef, (message) =>
    this.status.showError(message),
  );
  private readonly injector = inject(Injector);

  /** Member-list row: open the member's info over the list; "Message" opens/reuses a DM. */
  onSelectMember(member: MemberSummary): void {
    const accountId = this.store.activeAccountId();
    const roomId = this.store.activeRoomId();
    if (accountId && roomId) {
      this.openMemberInfo(member, { accountId, roomId });
    }
  }

  /**
   * Show a member's info as a modal surface over the Room surface slot, so the member list
   * stays underneath and shows a kick or ban once this closes. It belongs to the open
   * Conversation (`owner`): Workspace navigation does not close overlays, so this closes it
   * when another Room or Account becomes active, and nothing it started runs as the new Account.
   */
  private openMemberInfo(
    member: MemberSummary,
    owner: ExactRoomSelection,
  ): void {
    void this.panels.open(
      () => import('../member-info/member-info.component'),
      this.translate('rooms.shell.memberInfoLoadFailed'),
      () =>
        this.store.activeAccountId() === owner.accountId &&
        this.store.activeRoomId() === owner.roomId,
      ({ MemberInfoComponent }) =>
        this.showMemberInfo(MemberInfoComponent, member, owner),
    );
  }

  private showMemberInfo(
    MemberInfoComponent: Type<MemberInfoComponent>,
    member: MemberSummary,
    owner: ExactRoomSelection,
  ): void {
    const ref = this.dialog.open<string, MemberInfoComponent>(
      MemberInfoComponent,
      {
        ariaLabel: this.translate('rooms.shell.memberInfo'),
        // Its tabs differ in height; hung from the top, the header and tab strip stay put.
        align: 'top',
        inputs: {
          member,
          roomId: owner.roomId,
          owningAccountId: owner.accountId,
          direct: this.rooms.directRoomIds().has(owner.roomId),
          // A conversation's member list is always a room's; spaces have no conversation.
          targetName:
            this.rooms.rooms().find((r) => r.id === owner.roomId)?.name ??
            this.translate('rooms.shell.thisRoom'),
        },
      },
    );
    const closed = ref.closed.pipe(take(1));

    toObservable(
      computed(
        () =>
          this.store.activeAccountId() === owner.accountId &&
          this.store.activeRoomId() === owner.roomId,
      ),
      { injector: this.injector },
    )
      .pipe(
        filter((ownerActive) => !ownerActive),
        take(1),
        takeUntil(closed),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => ref.close());

    closed
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((messageUserId) => {
        if (messageUserId)
          this.startDirectMessage(messageUserId, owner.accountId);
      });
  }

  /**
   * Open (or reuse) a direct message with `userId` and navigate to it. Refused unless
   * `accountId` is still the active Account, which is the one a DM is created as. The shown
   * Account follows the client's active one a moment later, so both are read.
   */
  private startDirectMessage(userId: string, accountId: string): void {
    if (
      accountId !== this.store.activeAccountId() ||
      accountId !== this.identity.activeUserId()
    ) {
      this.status.showError(this.translate('rooms.shell.dmAccountSwitched'));
      return;
    }
    runWithBusy(this.rooms.createDirectMessage(userId), this.status).subscribe(
      (roomId) => this.nav.onSelectRoom({ roomId, accountId }),
    );
  }

  /**
   * Show the user card for a clicked mention or message sender, then carry out what the
   * viewer picks on it: open (or reuse) a DM, write a mention through `mention` (the card
   * offers it only when one is given), or open their full member info.
   *
   * With an `anchor` the card is a popover beside the clicked element, so the sentence a
   * mention sits in stays visible. Without one (an edit-history permalink, whose dialog has
   * already closed) it stays centred, and so does every touch pointer: see
   * `TrnSurfaceOptions.anchor`.
   */
  openUserCard(
    userId: string,
    anchor?: HTMLElement,
    mention?: () => void,
  ): void {
    const accountId = this.store.activeAccountId();
    if (!accountId) return;
    const roomId = this.store.activeRoomId();
    this.dialog
      .openAndWait$<UserCardResult, UserCardComponent>(UserCardComponent, {
        ariaLabel: this.translate('rooms.shell.user'),
        inputs: {
          userId,
          roomId,
          direct: !!roomId && this.rooms.directRoomIds().has(roomId),
          canMention: !!mention,
        },
        kind: 'popover',
        anchor,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result === 'message') this.startDirectMessage(userId, accountId);
        // The composer `mention` writes to is reused by the next Room, so not after a switch.
        else if (result === 'mention') {
          if (
            this.store.activeAccountId() === accountId &&
            this.store.activeRoomId() === roomId
          )
            mention?.();
        } else if (result === 'profile' && roomId) {
          const member = this.roomMembers
            .membersOf(roomId)
            .find((candidate) => candidate.userId === userId);
          // Refuses by itself once another Room or Account is active.
          if (member) this.openMemberInfo(member, { accountId, roomId });
        }
      });
  }
}
