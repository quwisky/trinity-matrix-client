import {
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ConversationKey,
  type ScheduleContext,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { type Mention } from '@trinity/util/matrix';
import {
  EMPTY,
  defer,
  finalize,
  map,
  of,
  switchMap,
  type Observable,
} from 'rxjs';
import { ScheduleMessageComponent } from './schedule-message.component';

/**
 * Presents {@link ScheduleMessageComponent}; emits whether the message was scheduled. With
 * `editing`, the dialog changes that scheduled message; with `context`, the new message is a
 * reply or goes into a thread.
 */
@Injectable({ providedIn: 'root' })
export class ScheduleMessageService {
  private readonly dialog = inject(TrnSurfaceService);
  private readonly scheduled = inject(ScheduledMessages);
  private open = false;

  /** Each account's limit as last read: a composer that opens later starts with it. */
  private readonly known = signal<ReadonlyMap<string, number>>(new Map());

  /**
   * The longest send-later delay of the account's homeserver; 0 when it offers none. Call it
   * in an injection context.
   */
  maxDelayMs(accountId: Signal<string | null>): Signal<number> {
    toObservable(accountId)
      .pipe(
        switchMap((id) =>
          id
            ? this.scheduled.maxDelayMs(id).pipe(map((ms) => [id, ms] as const))
            : EMPTY,
        ),
        takeUntilDestroyed(),
      )
      .subscribe(([id, ms]) =>
        this.known.update((known) =>
          // A read that failed says 0 too: it does not take Send later away again.
          ms === 0 && known.get(id) ? known : new Map(known).set(id, ms),
        ),
      );
    return computed(() => this.known().get(accountId() ?? '') ?? 0);
  }

  schedule$(
    conversation: ConversationKey,
    text: string,
    mentions: readonly Mention[],
    maxDelayMs: number,
    editing: ScheduledMessage | null = null,
    context: ScheduleContext = {},
  ): Observable<boolean> {
    return defer(() => {
      if (this.open) return of(false);
      this.open = true;
      return this.dialog
        .openAndWait$<boolean, ScheduleMessageComponent>(
          ScheduleMessageComponent,
          {
            autoFocus: '[data-autofocus]',
            dismissGuard: (dialog) => !dialog?.sending(),
            inputs: {
              conversation,
              text,
              mentions,
              maxDelayMs,
              editing,
              context,
            },
          },
        )
        .pipe(
          map((scheduled) => scheduled === true),
          finalize(() => (this.open = false)),
        );
    });
  }
}
