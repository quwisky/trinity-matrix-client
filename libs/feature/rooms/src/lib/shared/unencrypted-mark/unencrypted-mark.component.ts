import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { type MessageShield } from '@trinity/data-access/timeline';

/**
 * A message's shield outside the timeline (thread list, pins, search, edit history, media),
 * in the glyph and tone of the timeline row's own: mostly the not-encrypted mark. Not
 * focusable: it sits inside the row's button, whose accessible name must say the same.
 */
@Component({
  selector: 'trn-unencrypted-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, TrnIconComponent],
  // Its keys are the timeline's, wherever the mark is shown.
  providers: [provideTranslocoScope('timeline')],
  templateUrl: './unencrypted-mark.component.html',
  host: { class: 'inline-flex shrink-0 align-middle' },
})
export class UnencryptedMarkComponent {
  readonly shield = input.required<MessageShield>();
  readonly red = computed(
    () =>
      this.shield().level === 'unencrypted' || this.shield().level === 'red',
  );
  readonly icon = computed<TrnIconName>(() => {
    if (this.shield().level === 'unencrypted-history') return 'lock-open';
    return this.red() ? 'shield-alert' : 'shield-question';
  });
}
