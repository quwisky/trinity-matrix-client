import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetRowContentComponent,
} from '@trinity/components/overlay';

/**
 * Says what didn't work, above a card with a "Try again" row. More rows of that card can be
 * projected after it, each with its own divider.
 */
@Component({
  selector: 'trn-settings-retry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings-retry.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    TrnActionAvailability,
    TrnButton,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetRowContentComponent,
  ],
})
export class SettingsRetryComponent {
  readonly message = input.required<string>();
  /** Shows the message in the colour of errors. */
  readonly danger = input(false);
  /** Blocks "Try again" but leaves focus on it. */
  readonly busy = input(false);
  readonly retryTestId = input.required<string>();

  readonly retry = output<void>();
}
