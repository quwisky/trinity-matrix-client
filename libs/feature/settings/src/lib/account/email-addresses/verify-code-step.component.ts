import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
  signal,
} from '@angular/core';
import { FormField, FormRoot, form, required } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput, TrnLabel } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
} from '@trinity/components/overlay';

/** The "type the code we texted" step of verifying a phone number. */
@Component({
  selector: 'trn-verify-code-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './verify-code-step.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnInput,
    TrnLabel,
  ],
})
export class VerifyCodeStepComponent {
  private readonly model = signal({ code: '' });

  protected readonly codeForm = form(this.model, (path) => {
    required(path.code);
  });
  protected readonly missing = signal(false);

  /** Prefix of every `data-testid` and element id, so two dialogs can use the step. */
  readonly testIdPrefix = input.required<string>();
  readonly body = input.required<string>();
  readonly busy = input(false);
  readonly resendWaitMs = input(0);
  readonly continueWaitMs = input(0);
  /** The fresh-code line, shown after a resend. */
  readonly resent = input(false);
  /** Why the last Resend or Continue failed, if it did. */
  readonly error = input('');

  readonly submitted = output<string>();
  readonly resend = output<void>();
  readonly cancelled = output<void>();

  protected submit(): void {
    const code = this.model().code.trim();
    this.missing.set(code === '');
    if (code !== '') this.submitted.emit(code);
  }
}
