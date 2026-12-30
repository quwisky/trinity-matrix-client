import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  required,
  submit,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnFieldImports,
  TrnInput,
  TrnPasswordInputComponent,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { shownError } from '@trinity/util/ui';
import type { AccountQuestion } from '../shared/account-question';
import { serverAdminTranslator } from '../shared/server-admin-translator';

/** What the dialog closes with; nothing when it is cancelled. */
export interface NewPassword {
  readonly newPassword: string;
  readonly signOutDevices: boolean;
}

const EMPTY: NewPassword = { newPassword: '', signOutDevices: true };

/** Asks for someone's new password, which leaves only through `close()` and is not kept. */
@Component({
  selector: 'trn-server-admin-new-password-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './new-password-dialog.component.html',
  providers: [provideTranslocoScope('serverAdmin')],
  imports: [
    FormField,
    FormRoot,
    TranslocoDirective,
    TrnButton,
    TrnCheckboxComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnFieldImports,
    TrnInput,
    TrnPasswordInputComponent,
  ],
})
export class NewPasswordDialogComponent {
  private readonly dialogRef = inject<TrnDialogRef<NewPassword>>(TrnDialogRef);
  private readonly translate = serverAdminTranslator();
  private readonly model = signal(EMPTY);
  private readonly passwordInput =
    viewChild<ElementRef<HTMLInputElement>>('passwordInput');

  protected readonly shownError = shownError;
  protected readonly passwordForm = form(this.model, (path) => {
    required(path.newPassword, {
      message: () => this.translate()('serverAdmin.user.reset.required'),
    });
  });

  readonly question = input.required<AccountQuestion>();
  /** Whether to offer to sign out their devices; without it `signOutDevices` is false. */
  readonly offersSignOut = input(true);

  protected submitPassword(): void {
    void submit(this.passwordForm, async () => {
      const { newPassword, signOutDevices } = this.model();
      this.passwordForm().reset(EMPTY);
      this.dialogRef.close({
        newPassword,
        signOutDevices: this.offersSignOut() && signOutDevices,
      });
    });
    if (this.passwordForm.newPassword().invalid()) {
      this.passwordInput()?.nativeElement.focus();
    }
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}
