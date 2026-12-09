import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map, shareReplay, timer } from 'rxjs';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { DateTimeFormatService } from '@trinity/platform-native';
import { type ThreadSummary } from '@trinity/data-access/timeline';
import { relativeTimeLabel } from '../shared/relative-time';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';

// All mounted previews share a minute tick; the last unmount releases the timer.
const clock = timer(60_000, 60_000).pipe(
  map(() => Date.now()),
  shareReplay({ bufferSize: 1, refCount: true }),
);

@Component({
  selector: 'trn-message-thread-summary',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [UnencryptedMarkComponent, TrnIconComponent, TrnBadge],
  templateUrl: './message-thread-summary.component.html',
  styleUrl: './message-thread-summary.component.scss',
})
export class MessageThreadSummaryComponent {
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly now = toSignal(clock, { initialValue: Date.now() });

  readonly summary = input.required<ThreadSummary>();
  readonly latestReplyLabel = input<string | null>(null);
  readonly open = output<void>();

  readonly relativeReplyTime = computed(() => {
    const timestamp = this.summary().latestReplyTs;
    return timestamp
      ? relativeTimeLabel(timestamp, this.now(), this.dateTime.prefs().locales)
      : null;
  });

  readonly label = computed(() => {
    const summary = this.summary();
    const count = summary.replyCount;
    const base = `View thread, ${count} ${count === 1 ? 'reply' : 'replies'}`;
    const unread =
      summary.unreadCount > 0
        ? `, ${summary.unreadCount} unread${summary.highlight ? ', including mentions' : ''}`
        : '';
    const mark = summary.latestReplyShield
      ? ` (${summary.latestReplyShield.reason.toLowerCase()})`
      : '';
    const preview = summary.latestReplyPreview
      ? `, ${summary.latestReplySenderName ? `${summary.latestReplySenderName}: ` : ''}${summary.latestReplyPreview}${mark}`
      : '';
    const time = this.relativeReplyTime();
    return `${base}${unread}${preview}${time ? `, ${time}` : ''}`;
  });
}
