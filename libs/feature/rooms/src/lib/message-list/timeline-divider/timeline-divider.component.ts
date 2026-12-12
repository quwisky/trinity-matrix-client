import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';

/**
 * The rules that break up a timeline: a day boundary, the unread mark, and a thread's reply
 * count under its root. NOT inside `trn-message-row`: the row's measured height, which the
 * windowed list's prefix sums read, would then depend on whether a day changed above it.
 */
@Component({
  selector: 'trn-timeline-divider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [TranslocoDirective],
  templateUrl: './timeline-divider.component.html',
  styleUrl: './timeline-divider.component.scss',
})
export class TimelineDividerComponent {
  /**
   * `day` carries the date it announces; `unread` announces itself. A discriminated pair, not two
   * booleans: a row can need both, so the lists render two elements rather than one with a mode.
   */
  readonly kind = input.required<'day' | 'unread' | 'replies'>();
  /** The day label, or the reply count. Ignored for `unread`. */
  readonly label = input<string>('');
  /** Continue the avatar column across an unread marker inside a sender group. */
  readonly threadConnected = input(false);
}
