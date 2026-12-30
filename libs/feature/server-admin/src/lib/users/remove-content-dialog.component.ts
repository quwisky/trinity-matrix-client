import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  submit,
  validate,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnFieldImports,
  TrnInput,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import type { AdminUser } from '@trinity/data-access/server-admin';
import type { AccountQuestion } from '../shared/account-question';

/** What the dialog closes with; nothing when it is cancelled. */
export interface RemoveContentChoice {
  readonly messages: boolean;
  readonly files: boolean;
}

/** Asks what of a user's content to remove, and to type their user ID. */
@Component({
  selector: 'trn-server-admin-remove-content-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './remove-content-dialog.component.html',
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
  ],
})
export class RemoveContentDialogComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<RemoveContentChoice>>(TrnDialogRef);
  private readonly model = signal({ typed: '', messages: true, files: true });
  private readonly typedInput =
    viewChild<ElementRef<HTMLInputElement>>('typedInput');
  /** The field is left on the way to the checkboxes, which is no reason to complain yet. */
  private readonly isSubmitted = signal(false);

  protected readonly hasFiles = computed(() => this.fileCount() !== 0);
  protected readonly removalForm = form(this.model, (path) => {
    validate(path, ({ value }) =>
      !this.isSubmitted() ||
      value().messages ||
      (value().files && this.hasFiles())
        ? undefined
        : { kind: 'nothing' },
    );
    validate(path.typed, ({ value }) =>
      !this.isSubmitted() || value() === this.user().userId
        ? undefined
        : { kind: 'mismatch' },
    );
  });
  protected readonly choosesNothing = computed(
    () => this.removalForm().errors().length > 0,
  );
  protected readonly mismatches = computed(() =>
    this.removalForm.typed().invalid(),
  );

  readonly question = input.required<AccountQuestion>();
  readonly user = input.required<AdminUser>();
  /** Null when it could not be read. */
  readonly fileCount = input.required<number | null>();

  protected confirm(): void {
    this.isSubmitted.set(true);
    void submit(this.removalForm, async () => {
      const { messages, files } = this.model();
      this.dialogRef.close({ messages, files: files && this.hasFiles() });
    });
    if (this.mismatches()) this.typedInput()?.nativeElement.focus();
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}
