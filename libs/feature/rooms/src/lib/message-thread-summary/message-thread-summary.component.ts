import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { toSignal } from '@angular/core/rxjs-interop';
import { map, shareReplay, timer } from 'rxjs';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { DateTimeFormatService } from '@trinity/platform-native';
import { type ThreadSummary } from '@trinity/data-access/timeline';
import { relativeTimeLabel } from '../shared/relative-time';
import { roomsTranslator } from '../shared/rooms-translator';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';

// All mounted previews share a minute tick; the last unmount releases the timer.
const clock = timer(60_000, 60_000).pipe(
  map(() => Date.now()),
  shareReplay({ bufferSize: 1, refCount: true }),
);

@Component({
  selector: 'trn-message-thread-summary',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [
    TranslocoDirective,
    UnencryptedMarkComponent,
    TrnIconComponent,
    TrnBadge,
  ],
  templateUrl: './message-thread-summary.component.html',
  styleUrl: './message-thread-summary.component.scss',
})
export class MessageThreadSummaryComponent {
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly now = toSignal(clock, { initialValue: Date.now() });
  private readonly translate = roomsTranslator('timeline');

  readonly summary = input.required<ThreadSummary>();
  readonly latestReplyLabel = input<string | null>(null);
  readonly open = output<void>();

  readonly relativeReplyTime = computed(() => {
    const timestamp = this.summary().latestReplyTs;
    return timestamp
      ? relativeTimeLabel(
          timestamp,
          this.now(),
          this.dateTime.prefs().locales,
          this.translate()('rooms.shared.justNow'),
        )
      : null;
  });

  readonly label = computed(() => {
    const summary = this.summary();
    const mark = summary.latestReplyShield
      ? ` (${this.translate()(summary.latestReplyShield.reasonKey).toLowerCase()})`
      : '';
    const preview = summary.latestReplyPreview
      ? `${summary.latestReplySenderName ? `${summary.latestReplySenderName}: ` : ''}${summary.latestReplyPreview}${mark}`
      : '';
    const time = this.relativeReplyTime();
    return this.translate()('timeline.threadSummary.label', {
      count: summary.replyCount,
      unread:
        summary.unreadCount > 0
          ? summary.highlight
            ? 'mentions'
            : 'yes'
          : 'no',
      unreadCount: summary.unreadCount,
      hasPreview: preview ? 'yes' : 'no',
      preview,
      hasTime: time ? 'yes' : 'no',
      time,
    });
  });
}
