import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { type WorkspaceRoomNavigationOrigin } from '@trinity/application/workspace';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { type Mention } from '@trinity/util/matrix';
import type { ImagePackImage } from '@trinity/data-access/media';
import {
  EMPTY,
  catchError,
  filter,
  switchMap,
  takeUntil,
  throwError,
  type MonoTypeOperatorFunction,
  type Subscription,
} from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { JumpToDateService } from '../jump-to-date/jump-to-date.service';
import { type MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import {
  RoomLinkPreviewComponent,
  type RoomLinkPreviewResult,
} from '../room-link-preview/room-link-preview.component';
import { RoomShellStore } from './room-shell-store';
import { AccountRoutingService } from './account-routing.service';
import { MemberActionsService } from './member-actions.service';
import { ShellStatusService } from './shell-status.service';
import { RoomSurfaceLifecycle } from './room-surface-lifecycle';
import { type BatchItem, type BatchOutcome } from '../shared/send-media-batch';
import { MessageSendActions } from './message-send-actions';

/**
 * Everything done to or from a message: sending, editing, deleting, reacting, replying,
 * polls, attachments, threads, pins, in-room search, and following a matrix.to link.
 */
@Injectable()
export class MessageActionsService {
  private panelJump?: Subscription;
  private readonly store = inject(RoomShellStore);
  private readonly translate = injectRoomsTranslate();
  private readonly roomSurfaces = inject(RoomSurfaceLifecycle);
  private readonly routing = inject(AccountRoutingService);
  private readonly memberActions = inject(MemberActionsService);
  private readonly status = inject(ShellStatusService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly jumpToDateSvc = inject(JumpToDateService);
  private readonly conversations = inject(ConversationRuntime);
  private readonly timeline = this.conversations.timeline;
  private readonly sending = new MessageSendActions();
  private readonly dialog = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly activeRoomId$ = toObservable(this.store.activeRoomId);

  readonly uploadProgress = this.sending.uploadProgress;

  /**
   * Route a `matrix.to` permalink clicked in a message (or a click on its sender), in-app. A user shows a profile
   * card (from which the viewer can start a DM); a room resolves its id/alias and — if
   * we're joined — opens it, then jumps to a linked event. A room we haven't joined
   * surfaces a toast rather than navigating.
   */
  onMatrixLink(
    { target, anchor, mention }: MatrixLinkClick,
    origin: WorkspaceRoomNavigationOrigin = 'room-action',
  ): void {
    if (target.kind === 'invalid') {
      void this.status.showError(this.translate('rooms.shell.linkMalformed'));
      return;
    }
    if (target.kind === 'user') {
      // The anchor travels through so the card is pinned to the mention or sender that was
      // clicked rather than centred over the conversation it is about.
      this.memberActions.openUserCard(target.userId, anchor, mention);
      return;
    }
    if (!target.eventId) {
      this.openRoomLinkPreview(target, origin);
      return;
    }
    this.rooms
      .resolveRoomId(target.roomIdOrAlias)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (roomId) =>
          this.routing.openLinkedRoom(roomId, target.eventId, origin),
        error: () =>
          void this.status.showError(
            this.translate('rooms.shell.openRoomFailed'),
          ),
      });
  }

  private openRoomLinkPreview(
    target: Extract<
      Exclude<MatrixLinkClick['target'], { kind: 'invalid' }>,
      { kind: 'room' }
    >,
    origin: WorkspaceRoomNavigationOrigin,
  ): void {
    this.dialog
      .openAndWait$<RoomLinkPreviewResult | null, RoomLinkPreviewComponent>(
        RoomLinkPreviewComponent,
        {
          autoFocus: 'first-heading',
          inputs: { target },
        },
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (!result) return;
        if (result.membershipChanged) {
          this.routing.openConfirmedLinkedRoom(
            {
              kind: result.isSpace ? 'space' : 'room',
              roomId: result.roomId,
              accountId: result.accountId,
            },
            origin,
          );
          return;
        }
        if (result.isSpace) {
          this.routing.onSelectSpaceRow({
            spaceId: result.roomId,
            accountId: result.accountId,
          });
          return;
        }
        this.routing.onSelectRoomSelection(
          { roomId: result.roomId, accountId: result.accountId },
          origin,
        );
      });
  }

  /**
   * Open the thread rooted at `rootEventId` (raised by a message's indicator).
   *
   * Writes the shell's one right-hand slot rather than opening a dialog; one slot makes
   * "only one at a time" structural, with no re-entrancy guards.
   */
  onOpenThread(rootEventId: string): void {
    this.roomSurfaces.transition({
      kind: 'open-thread',
      rootEventId,
    });
  }

  /** Open the threads-list panel for the active room (header "Threads" button). */
  openThreadsList(): void {
    this.roomSurfaces.transition({
      kind: 'open-threads',
    });
  }

  /**
   * A row picked in the threads list: show that thread. The list and the view never stack;
   * picking a row REPLACES the list in the slot.
   */
  onThreadPicked(rootEventId: string): void {
    this.onOpenThread(rootEventId);
  }

  /**
   * A row picked in the pinned panel or in search: jump the timeline to it.
   *
   * Bumping the lifecycle's jump revision guarantees the list effect re-fires when the same
   * message is picked twice — the target alone would not change, so nothing would happen.
   *
   * The slot CLOSES on a pick: below the `members` breakpoint it is a full-width drawer over
   * the timeline, so jumping with it open scrolls a message the user cannot see and the jump
   * appears to do nothing. `pin-messages.spec.mts` asserts the close.
   *
   * CLOSE FIRST, THEN JUMP, and the order is load-bearing. The list scrolls by looking the
   * row up in the DOM, so a jump issued while the panel is still laid out measures a
   * timeline that is about to get ~480px wider — the row is scrolled to a position it no
   * longer occupies once the panel goes, and lands off screen. `afterNextRender` puts the
   * jump after the layout it depends on.
   *
   * A message the timeline cannot page back to stays in the pinned or media panel it was
   * picked in, shown in context there.
   */
  onPanelJump(eventId: string): void {
    const from = this.roomSurfaces.renderedSurface();
    // The latest pick wins: an earlier one still paging would act under the reader.
    this.panelJump?.unsubscribe();
    // A pin or hit may be older than the loaded timeline; page it in first, or the
    // list has no row to scroll to. Already-loaded events resolve synchronously.
    this.panelJump = this.timeline
      .loadEvent(eventId)
      .pipe(this.untilRoomChanges(), takeUntilDestroyed(this.destroyRef))
      .subscribe((loaded) => {
        if (loaded) {
          this.roomSurfaces.transition({ kind: 'reveal-message', eventId });
        } else if (
          this.roomSurfaces.renderedSurface() !== from ||
          this.roomSurfaces.transition({ kind: 'show-far-message', eventId })
            .kind !== 'applied'
        ) {
          void this.status.showError(
            this.translate('rooms.shell.messageLoadFailed'),
          );
        }
      });
  }

  /** Back from a message shown in context to the panel's own list. */
  closeFarMessage(): void {
    this.roomSurfaces.transition({ kind: 'close-far-message' });
  }

  /** Open the thread a search result replied in, at that reply. */
  onSearchHitInThread(hit: { rootEventId: string; eventId: string }): void {
    this.roomSurfaces.transition({
      kind: 'open-thread',
      rootEventId: hit.rootEventId,
      revealEventId: hit.eventId,
    });
  }

  /** Open the room an all-rooms search result came from, at that message. */
  onSearchHitElsewhere(hit: { roomId: string; eventId: string }): void {
    this.routing.openLinkedRoom(hit.roomId, hit.eventId, 'global-search');
  }

  /** Pin or unpin a message from its overflow menu, resolving which by current state. */
  onTogglePin(eventId: string): void {
    const pinning = !this.conversations.pins.isPinned(eventId);
    const action = pinning
      ? this.conversations.pins.pin(eventId)
      : this.conversations.pins.unpin(eventId);
    action.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (outcome) => {
        if (outcome.kind === 'applied') {
          this.status.showSuccess(
            pinning
              ? this.translate('rooms.shell.pinned')
              : this.translate('rooms.shell.unpinned'),
          );
        } else {
          void this.showPinFailure(pinning);
        }
      },
      error: () => void this.showPinFailure(pinning),
    });
  }

  private showPinFailure(pinning: boolean): void {
    void this.status.showError(
      pinning
        ? this.translate('rooms.shell.pinFailed')
        : this.translate('rooms.shell.unpinFailed'),
    );
  }

  /** Show the pinned-messages panel in the slot; rows arrive back via {@link onPanelJump}. */
  openPinnedPanel(): void {
    this.roomSurfaces.transition({
      kind: 'open-pinned',
    });
  }

  /** Show the room's media and files in the slot; a pick arrives back via {@link onPanelJump}. */
  openMediaPanel(): void {
    this.roomSurfaces.transition({ kind: 'open-media' });
  }

  loadOlder(): void {
    this.timeline
      .loadOlder()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  onSend(message: { body: string; mentions: Mention[] }): void {
    this.sending.onSend(message);
  }

  onSendCaption(caption: { body: string; mentions: Mention[] }): void {
    this.sending.onSendCaption(caption);
  }

  onSendSticker(sticker: ImagePackImage): void {
    this.sending.onSendSticker(sticker);
  }

  onPollVote(vote: { pollId: string; answerIds: readonly string[] }): void {
    this.sending.onPollVote(vote);
  }

  onPollEnd(pollId: string): void {
    this.sending.onPollEnd(pollId);
  }

  onSendMedia(batch: {
    items: readonly BatchItem[];
    caption: string;
    onOutcomes: (outcomes: readonly BatchOutcome[]) => void;
  }): void {
    this.sending.onSendMedia(batch);
  }

  onDelete(messageId: string): void {
    this.sending.onDelete(messageId);
  }

  onReact(reaction: { id: string; key: string }): void {
    this.sending.onReact(reaction);
  }

  onRetry(messageId: string): void {
    this.sending.onRetry(messageId);
  }

  onEditUnsent(messageId: string): void {
    this.sending.onEditUnsent(messageId);
  }

  onCancel(messageId: string): void {
    this.sending.onCancel(messageId);
  }

  /**
   * Show in-room message search in the slot; hits arrive back via {@link onPanelJump}.
   */
  openMessageSearch(): void {
    this.roomSurfaces.transition({
      kind: 'open-search',
    });
  }

  /**
   * Ask for a date, then scroll the timeline to the first message on it.
   *
   * The jump reuses the lifecycle's target and revision pair as in-room search, so there is
   * one definition of "scroll the list to this event". `TimelineService.jumpToDate` has to
   * page history in until the event is actually loaded, because the list scrolls by DOM
   * lookup and an id it has never rendered is a silent no-op.
   *
   * Each unhappy outcome says its own thing: "too far back", "no messages that day" and "your
   * server cannot do this" would send people looking for a problem that is not theirs if
   * collapsed into one message.
   */
  jumpToDate(): void {
    if (!this.store.activeRoomId()) {
      return;
    }
    this.jumpToDateSvc
      .pick$()
      .pipe(
        filter((at): at is number => at !== null),
        switchMap((at) => this.timeline.jumpToDate(at)),
        this.untilRoomChanges(),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          if (result.kind === 'found') {
            this.roomSurfaces.transition({
              kind: 'reveal-message',
              eventId: result.eventId,
            });
            return;
          }
          void this.status.showError(
            this.translate(JUMP_FAILURE_KEY[result.kind]),
          );
        },
        error: () =>
          void this.status.showError(this.translate('rooms.shell.jumpFailed')),
      });
  }

  /**
   * End a jump when the person leaves its room: its outcome would be shown in the room
   * they moved to, and unsubscribing stops its paging. The room and account are also read
   * on each outcome, since `activeRoomId$` only emits on the next effect run.
   */
  private untilRoomChanges<T>(): MonoTypeOperatorFunction<T> {
    const roomId = this.store.activeRoomId();
    const accountId = this.store.activeAccountId();
    const stillThere = () =>
      this.store.activeRoomId() === roomId &&
      this.store.activeAccountId() === accountId;
    return (source) =>
      source.pipe(
        filter(stillThere),
        catchError((err: unknown) =>
          stillThere() ? throwError(() => err) : EMPTY,
        ),
        takeUntil(this.activeRoomId$.pipe(filter((id) => id !== roomId))),
      );
  }
}

/** What to say for each outcome that is not a successful jump. */
const JUMP_FAILURE_KEY = {
  'too-far': 'rooms.shell.jump.tooFar',
  'no-event': 'rooms.shell.jump.noEvent',
  unsupported: 'rooms.shell.jump.unsupported',
  failed: 'rooms.shell.jump.failed',
} as const;
