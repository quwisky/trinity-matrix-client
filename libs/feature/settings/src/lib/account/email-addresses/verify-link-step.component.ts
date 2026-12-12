import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
} from '@trinity/components/overlay';

/** The "open the link, then Continue" step of verifying an email address. */
@Component({
  selector: 'trn-verify-link-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './verify-link-step.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnButton, TrnDialogActions, TrnDialogDismiss],
})
export class VerifyLinkStepComponent {
  readonly email = input.required<string>();
  /** Prefix of every `data-testid`, so a second dialog can reuse the step. */
  readonly testIdPrefix = input('add-email');
  /** Replaces the default line, for a step that is not about adding an address. */
  readonly body = input('');
  readonly busy = input(false);
  readonly notVerified = input(false);
  readonly resendWaitMs = input(0);
  readonly continueWaitMs = input(0);
  /** The fresh-link line, shown after a resend. */
  readonly resent = input(false);
  /** Why the last Resend or Continue failed, if it did. */
  readonly error = input('');

  readonly continue = output<void>();
  readonly resend = output<void>();
  readonly cancelled = output<void>();
}
