import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  minLength,
  required,
  schema,
  validateTree,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnFieldImports,
  TrnInput,
  TrnPasswordInputComponent,
} from '@trinity/components/controls';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';
import { PasswordChange } from './password-change';

/** Minimum length we require for a new password (a light client-side guard). */
const MIN_PASSWORD = 8;

/** The change-password form's model. */
type PasswordModel = Record<
  'currentPassword' | 'newPassword' | 'confirmPassword',
  string
>;

/**
 * One message covers every incomplete-field case: the fields are masked, so naming which
 * hidden box is short tells the user little.
 */
const INCOMPLETE = 'settings.account.password.incomplete';

/**
 * Every rule the change-password form has, including the two that compare fields, so
 * validity is one answer: `submit()` asks the form and reports what it says.
 */
const passwordSchema = schema<PasswordModel>((path) => {
  required(path.currentPassword, { message: INCOMPLETE });
  required(path.newPassword, { message: INCOMPLETE });
  minLength(path.newPassword, MIN_PASSWORD, { message: INCOMPLETE });
  required(path.confirmPassword, { message: INCOMPLETE });

  // Cross-field, so it belongs to the tree: neither password is wrong alone, the pair disagrees.
  validateTree(path, ({ value }) => {
    const { currentPassword, newPassword, confirmPassword } = value();
    if (newPassword !== confirmPassword) {
      return {
        kind: 'passwordMismatch',
        message: 'settings.account.password.mismatch',
      };
    }
    if (newPassword === currentPassword) {
      return {
        kind: 'passwordReused',
        message: 'settings.account.password.reused',
      };
    }
    return undefined;
  });
});

/**
 * Settings › Account › Change password. The page owns the request through `PasswordChange`,
 * which it provides to this sheet together with `ShownAccount`.
 */
@Component({
  selector: 'trn-change-password-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './change-password-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnDialogShellComponent,
    TrnFieldImports,
    TrnInput,
    TrnPasswordInputComponent,
  ],
})
export class ChangePasswordSheetComponent {
  private readonly sheet = inject<TrnDialogRef<null>>(TrnDialogRef);
  private readonly passwordChange = inject(PasswordChange);
  private readonly shownAccountId = inject(ShownAccount).id;
  private readonly translate = settingsTranslator();
  private readonly passwords = signal<PasswordModel>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  protected readonly passwordForm = form(this.passwords, passwordSchema);
  protected readonly saving = signal(false);
  /** Last failure (bad password, mismatch, server error), or null. */
  protected readonly error = signal<string | null>(null);

  /** The account whose password is changed. */
  readonly accountId = input.required<string>();

  canDismiss(): boolean {
    return !this.saving();
  }

  /** Validates, then changes the password and closes. */
  protected submit(): void {
    // A password typed for one account must never be sent to another's server. The sheet closes
    // a render after an account switch, so a press can still come before that.
    if (this.saving() || this.accountId() !== this.shownAccountId()) {
      return;
    }
    if (this.passwordForm().invalid()) {
      this.error.set(
        this.translate()(this.firstError() ?? INCOMPLETE, {
          min: MIN_PASSWORD,
        }),
      );
      return;
    }
    const { currentPassword, newPassword } = this.passwords();
    this.passwordChange
      .run(currentPassword, newPassword, {
        busy: this.saving,
        error: this.error,
      })
      .subscribe(() => this.sheet.close(null));
  }

  /**
   * The message key for whatever is currently wrong. Field errors come before tree errors, so a
   * short password reads as "fill this in properly", not as a mismatch it also has.
   */
  private firstError(): string | null {
    const fields = [
      this.passwordForm.currentPassword,
      this.passwordForm.newPassword,
      this.passwordForm.confirmPassword,
    ];
    for (const field of fields) {
      const message = field().errors()[0]?.message;
      if (message) {
        return message;
      }
    }
    return this.passwordForm().errors()[0]?.message ?? null;
  }
}
