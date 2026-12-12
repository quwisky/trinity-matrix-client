import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, throwError, type Observable } from 'rxjs';
import { TrnToastService } from '@trinity/components/overlay';
import {
  TimelineActionsService,
  isEditableMessage,
  type ConversationThread,
  type ConversationThreadOutcome,
} from '@trinity/data-access/timeline';
import { latestGuard } from '@trinity/util/ui';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import type { MessageListCommands } from '../message-list/message-list-commands';
import type { ComposerSubmit } from '../message-composer/message-composer.component';
import {
  batchFailureToast,
  sendMediaBatch,
  sendViaCapability,
  type BatchItem,
  type BatchOutcome,
  type BatchProgress,
} from '../shared/send-media-batch';

/**
 * The thread view's send, edit, reply, media, react and retry commands, with the local
 * editing/reply state and upload ownership they share. Provided by the thread view, so one
 * instance lives and dies with one panel. The view owns the open {@link thread} and calls
 * {@link reset} when it switches to another one.
 */
@Injectable()
export class ThreadCommands implements MessageListCommands {
  private readonly timelineActions = inject(TimelineActionsService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly destroyRef = inject(DestroyRef);
  /** Identity allocator and current owner for the progress signal shared by threads. */
  private readonly uploads = latestGuard();
  private readonly editingIdState = signal<string | null>(null);
  private readonly editSending = signal(false);
  /** Bumped whenever the edit target changes, so a late outcome cannot close a newer edit. */
  private editRevision = 0;

  /** The exact thread child every command is routed through; set by the view. */
  readonly thread = signal<ConversationThread | null>(null);
  /** Id of the thread message being edited, or null. */
  readonly editingId = this.editingIdState.asReadonly();
  /** An edit is still resolving; a second submit is refused, as the room's compose does. */
  readonly sending = this.editSending.asReadonly();
  /** Id of the thread message being replied to, or null. */
  readonly replyingToId = signal<string | null>(null);
  /** Which file of how many is uploading, and how far along, or null when idle. */
  readonly uploadProgress = signal<BatchProgress | null>(null);

  /** Forget the edit/reply in progress and orphan any upload, on a thread switch. */
  reset(): void {
    this.cancelEdit();
    this.replyingToId.set(null);
    this.uploads.invalidate();
    this.uploadProgress.set(null);
  }

  startEdit(id: string): void {
    this.replyingToId.set(null);
    this.setEditing(id);
  }

  cancelEdit(): void {
    this.setEditing(null);
  }

  /** The message list's edit; the thread composer seeds the body from the row itself. */
  beginEdit(id: string): void {
    this.startEdit(id);
  }

  beginReply(id: string): void {
    this.startReply(id);
  }

  cancelReply(): void {
    this.replyingToId.set(null);
  }

  private setEditing(id: string | null): void {
    this.editRevision += 1;
    // shortcut: text typed while an edit resolves is lost when it lands, as the thread composer
    // reports no draft changes; upgrade when threads move behind the Conversation compose.
    this.editSending.set(false);
    this.editingIdState.set(id);
  }

  startReply(id: string): void {
    this.cancelEdit();
    this.replyingToId.set(id);
  }

  /** Edit the most recent editable own message in the thread (Up-arrow shortcut). */
  editLastOwn(): void {
    const msgs = this.thread()?.messages() ?? [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (isEditableMessage(msgs[i])) {
        this.setEditing(msgs[i].id);
        return;
      }
    }
  }

  /**
   * A batch caption, posted plainly into the thread. Deliberately NOT routed through
   * {@link submit}: it predates an upload that may take minutes, so an edit or reply started
   * since is not what it belongs to.
   */
  sendCaption({ text, mentions }: ComposerSubmit): void {
    this.run(
      (t) => t.send(text, mentions),
      this.translate('timeline.thread.error.caption'),
    );
  }

  /** Composer submit — routes to an edit or reply when active, else a new send. */
  submit({ text, mentions }: ComposerSubmit): void {
    const editId = this.editingId();
    const replyId = this.replyingToId();
    if (editId) {
      if (this.editSending() || !this.thread()) return;
      const revision = this.editRevision;
      this.editSending.set(true);
      // Ends the edit only once it lands: a refused one keeps the composer's text to retry.
      this.run(
        (t) => t.edit(editId, text, mentions),
        this.translate('timeline.thread.error.edit'),
        {
          onApplied: () => {
            if (this.editRevision === revision) this.cancelEdit();
          },
          onSettled: () => {
            if (this.editRevision === revision) this.editSending.set(false);
          },
        },
      );
    } else if (replyId) {
      this.replyingToId.set(null);
      // The reply's local echo (and its failed/retry state) surfaces the result.
      this.run(
        (t) => t.reply(replyId, text, mentions),
        this.translate('timeline.thread.error.reply'),
      );
    } else {
      this.run(
        (t) => t.send(text, mentions),
        this.translate('timeline.thread.error.send'),
      );
    }
  }

  /** The thread's half of the batch send — see `MessageSendActions.onSendMedia`. */
  sendMedia({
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
    // Pinned for the whole batch, as on the room path: the thread is resolved on SUBSCRIBE
    // and item N subscribes long after the press, so opening another thread mid-batch would
    // deliver the rest into that one.
    const pinnedThread = this.thread();
    let abandoned = 0;
    sendMediaBatch(
      items,
      caption,
      (_file, itemCaption, progress, media) => {
        if (!pinnedThread || this.thread() !== pinnedThread) {
          abandoned++;
          return throwError(() => new Error('thread changed mid-batch'));
        }
        return sendViaCapability(
          pinnedThread.media.send(media, itemCaption),
          progress,
          (failure) => {
            if (failure === 'conversation-unavailable') abandoned++;
          },
        );
      },
      reportProgress,
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcomes) => {
        onOutcomes(outcomes);
        const failed = outcomes.filter((outcome) => outcome.failed).length;
        if (!failed) {
          return;
        }
        this.showError(
          batchFailureToast(failed, abandoned, 'thread', this.translate),
        );
      });
  }

  react(messageId: string, key: string): void {
    this.run(
      (t) => t.toggleReaction(messageId, key),
      this.translate('timeline.thread.error.reaction'),
    );
  }

  /** Cast a vote on a poll in the thread (room-level m.poll.response). */
  voteInPoll(pollId: string, answerIds: readonly string[]): void {
    this.runAction(
      this.timelineActions.votePoll(pollId, answerIds),
      this.translate('timeline.thread.error.vote'),
    );
  }

  /** Close a poll from the thread view. */
  endPoll(pollId: string): void {
    this.runAction(
      this.timelineActions.endPoll(pollId),
      this.translate('timeline.thread.error.endPoll'),
    );
  }

  retry(messageId: string): void {
    this.run(
      (t) => t.retry(messageId),
      this.translate('timeline.thread.error.retry'),
    );
  }

  cancel(messageId: string): void {
    this.run(
      (t) => t.cancel(messageId),
      this.translate('timeline.thread.error.cancel'),
    );
  }

  /** Redact a message the reader has already confirmed deleting (the message list asks). */
  delete(messageId: string): void {
    this.run(
      (t) => t.redact(messageId),
      this.translate('timeline.thread.error.delete'),
    );
  }

  /** Run a fire-and-forget room action, surfacing a failure as a toast. */
  private runAction(action: Observable<void>, failureMessage: string): void {
    action.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      error: () => this.showError(failureMessage),
    });
  }

  /** Run a command on the open thread (resolved now), surfacing a rejection as a toast. */
  private run(
    command: (
      thread: ConversationThread,
    ) => Observable<ConversationThreadOutcome>,
    failureMessage: string,
    edit?: { onApplied: () => void; onSettled: () => void },
  ): void {
    const thread = this.thread();
    if (!thread) return;
    command(thread)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => edit?.onSettled()),
      )
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'rejected') this.showError(failureMessage);
          else edit?.onApplied();
        },
        error: () => this.showError(failureMessage),
      });
  }

  private showError(message: string): void {
    this.toast.show(message, { duration: 4000, variant: 'danger' });
  }
}
