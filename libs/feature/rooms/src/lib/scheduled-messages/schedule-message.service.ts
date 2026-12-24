import { Injectable, inject } from '@angular/core';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  type ConversationKey,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { type Mention } from '@trinity/util/matrix';
import { defer, finalize, map, of, type Observable } from 'rxjs';
import { ScheduleMessageComponent } from './schedule-message.component';

/**
 * Presents {@link ScheduleMessageComponent}; emits whether the message was scheduled. With
 * `editing`, the dialog changes that scheduled message.
 */
@Injectable({ providedIn: 'root' })
export class ScheduleMessageService {
  private readonly dialog = inject(TrnSurfaceService);
  private open = false;

  schedule$(
    conversation: ConversationKey,
    text: string,
    mentions: readonly Mention[],
    maxDelayMs: number,
    editing: ScheduledMessage | null = null,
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
            inputs: { conversation, text, mentions, maxDelayMs, editing },
          },
        )
        .pipe(
          map((scheduled) => scheduled === true),
          finalize(() => (this.open = false)),
        );
    });
  }
}
