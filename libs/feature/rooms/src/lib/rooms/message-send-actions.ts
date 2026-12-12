import { DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { ImagePackImage } from '@trinity/data-access/media';
import {
  type ConversationHandle,
  type ConversationMessageOutcome,
  ConversationRuntime,
  TimelineActionsService,
} from '@trinity/data-access/timeline';
import { type Mention } from '@trinity/util/matrix';
import { latestGuard } from '@trinity/util/ui';
import { Observable, throwError } from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import {
  batchFailureToast,
  sendMediaBatch,
  sendViaCapability,
  type BatchItem,
  type BatchOutcome,
  type BatchProgress,
} from '../shared/send-media-batch';
import { ShellStatusService } from './shell-status.service';

/**
 * Sending and changing messages in the focused conversation, owned by `MessageActionsService`.
 *
 * `uploadProgress` lives here rather than in the store because nothing outside this cluster
 * writes it; the composer binds it through the page's alias while an attachment is in flight.
 */
export class MessageSendActions {
  private readonly status = inject(ShellStatusService);
  private readonly translate = injectRoomsTranslate();
  private readonly conversations = inject(ConversationRuntime);
  private readonly timeline = this.conversations.timeline;
  private readonly compose = this.conversations.compose;
  private readonly messageCommands = this.conversations.messages;
  private readonly timelineActions = inject(TimelineActionsService);
  private readonly destroyRef = inject(DestroyRef);

  /**
   * Which file of how many is uploading, and how far along, or null when idle.
   *
   * A record rather than a bare fraction because a send is a batch: without the position the
   * bar restarts from zero per file with nothing saying it is the third of five.
   */
  readonly uploadProgress = signal<BatchProgress | null>(null);

  /** Identity allocator and current owner for the progress signal shared by rooms. */
  private readonly uploads = latestGuard();

  /**
   * The conversation of the batch whose outcomes are being reported. The composer sends that
   * batch's caption synchronously from `onOutcomes`, before it has rendered a room change.
   */
  private settlingBatch: ConversationHandle | null = null;

  onSend({ body, mentions }: { body: string; mentions: Mention[] }): void {
    // The text leaves the draft with the send. A failed message keeps it in its own row, with
    // Retry; a send that left no echo puts it back in the draft.
    this.compose.setDraft(body);
    const editing = this.compose.intent().kind === 'edit';
    this.compose
      .submit(mentions)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        // A failed message keeps its echo to retry from; a failed edit's echo is gone. A second
        // Enter while one is pending, or an empty draft, tried nothing.
        if (
          editing &&
          outcome.kind === 'rejected' &&
          outcome.failure !== 'send-in-progress' &&
          outcome.failure !== 'empty-draft'
        ) {
          void this.status.showError(this.translate('rooms.shell.editFailed'));
        }
      });
  }

  /**
   * A batch caption: its own message, not the edit, reply or draft in the box by now. It goes
   * to the conversation its files went to. Once that one is no longer focused, its compose
   * keeps the text as its draft, which needs no toast.
   */
  onSendCaption({
    body,
    mentions,
  }: {
    body: string;
    mentions: Mention[];
  }): void {
    const failed = (): void =>
      void this.status.showError(this.translate('rooms.shell.captionFailed'));
    (this.settlingBatch?.compose ?? this.compose)
      .sendMessage(body, mentions)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (
            outcome.kind === 'rejected' &&
            outcome.failure === 'send-rejected'
          ) {
            failed();
          }
        },
        error: failed,
      });
  }

  onSendSticker(sticker: ImagePackImage): void {
    if (this.timeline.roomEncrypted) {
      this.status.showWarning(this.translate('rooms.shell.stickerPublic'));
    }
    this.runAction(
      this.timelineActions.sendSticker(sticker),
      this.translate('rooms.shell.stickerFailed'),
    );
  }

  /** Cast a vote on a poll (m.poll.response). */
  onPollVote({
    pollId,
    answerIds,
  }: {
    pollId: string;
    answerIds: readonly string[];
  }): void {
    this.runAction(
      this.timelineActions.votePoll(pollId, answerIds),
      this.translate('rooms.shell.voteFailed'),
    );
  }

  /** Close a poll (m.poll.end). */
  onPollEnd(pollId: string): void {
    this.runAction(
      this.timelineActions.endPoll(pollId),
      this.translate('rooms.shell.pollEndFailed'),
    );
  }

  /**
   * Send staged attachments as N events, one at a time and in order.
   *
   * The upload phase has no echo, so the batch drives a determinate bar from each file's
   * fraction; once an event is sent the SDK's echo + retry path takes over (like `onSend`).
   * `sendMediaBatch` resolves rather than throwing, so per-item failures arrive as outcomes
   * and the composer keeps those files staged for a retry; `runAction`'s blanket toast would
   * not say which file failed.
   */
  onSendMedia({
    items,
    caption,
    onOutcomes,
  }: {
    items: readonly BatchItem[];
    caption: string;
    onOutcomes: (outcomes: readonly BatchOutcome[]) => void;
  }): void {
    const token = this.uploads.next();
    const reportProgress = (progress: BatchProgress | null): void => {
      if (!this.uploads.isCurrent(token)) {
        return;
      }
      if (progress === null) {
        this.uploads.invalidate();
      }
      this.uploadProgress.set(progress);
    };
    // Pin the immutable Account-and-Room handle for the whole batch: the focused proxy
    // resolves on SUBSCRIBE, which suits a single press but not item N, subscribed minutes
    // later. Room id alone is insufficient because two Accounts can share a Matrix room id.
    const pinnedConversation = this.conversations.focused();
    let abandoned = 0;
    sendMediaBatch(
      items,
      caption,
      (_file, itemCaption, progress, media) => {
        if (
          !pinnedConversation ||
          this.conversations.focused() !== pinnedConversation
        ) {
          abandoned++;
          return throwError(() => new Error('conversation changed mid-batch'));
        }
        return sendViaCapability(
          pinnedConversation.media.send(media, itemCaption),
          progress,
        );
      },
      reportProgress,
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      // `onOutcomes` also releases the composer's send latch, and it rides the value rather
      // than a `finalize` because it carries which items failed. The one path that skips it
      // is unsubscribe — and this service belongs to the page the composer lives in, so
      // there is no composer left to strand when that happens.
      .subscribe((outcomes) => {
        this.settlingBatch = pinnedConversation;
        try {
          onOutcomes(outcomes);
        } finally {
          this.settlingBatch = null;
        }
        const failed = outcomes.filter((outcome) => outcome.failed).length;
        if (!failed) {
          return;
        }
        void this.status.showError(
          batchFailureToast(failed, abandoned, 'room', this.translate),
        );
      });
  }

  // Delete/react have no visible local echo, so a failure would otherwise be
  // silent — surface it as a toast.
  onDelete(messageId: string): void {
    this.runMessageAction(
      this.messageCommands.redact(messageId),
      this.translate('rooms.shell.deleteFailed'),
    );
  }

  onReact(reaction: { id: string; key: string }): void {
    this.runMessageAction(
      this.messageCommands.toggleReaction(reaction.id, reaction.key),
      this.translate('rooms.shell.reactionFailed'),
    );
  }

  /** Resend a failed message by its id. Its text lives in its row, never in the draft. */
  onRetry(messageId: string): void {
    this.runMessageAction(
      this.messageCommands.retry(messageId),
      this.translate('rooms.shell.retryFailed'),
    );
  }

  /** Put a failed message back into the composer, to change it and send it again. */
  onEditUnsent(messageId: string): void {
    const failed = this.translate('rooms.shell.toComposerFailed');
    this.messageCommands
      .toComposer(messageId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (outcome.kind !== 'rejected') return;
          this.status.showError(
            outcome.failure === 'edit-in-progress'
              ? this.translate('rooms.shell.finishEditFirst')
              : failed,
          );
        },
        error: () => this.status.showError(failed),
      });
  }

  onCancel(messageId: string): void {
    this.runMessageAction(
      this.messageCommands.cancel(messageId),
      this.translate('rooms.shell.cancelFailed'),
    );
  }

  /** Run a fire-and-forget timeline action, surfacing a failure as a toast. */
  private runAction(action: Observable<void>, failureMessage: string): void {
    action.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      error: () => void this.status.showError(failureMessage),
    });
  }

  private runMessageAction(
    action: Observable<ConversationMessageOutcome>,
    failureMessage: string,
  ): void {
    action.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (outcome) => {
        if (outcome.kind === 'rejected') {
          void this.status.showError(failureMessage);
        }
      },
      error: () => void this.status.showError(failureMessage),
    });
  }
}
