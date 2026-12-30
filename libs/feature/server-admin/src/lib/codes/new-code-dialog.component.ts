import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { FormField, FormRoot, form, submit } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { serverAdminTranslator } from '../shared/server-admin-translator';

/** What the dialog closes with; nothing when it is cancelled. */
export interface NewCodeLimits {
  /** Null for no limit. */
  readonly accounts: number | null;
  /** Null for no end. */
  readonly days: number | null;
}

/** A `trn-select` takes null for "nothing chosen", so having no limit needs a value of its own. */
type Choice = number | 'none';

const ACCOUNTS: readonly Choice[] = [1, 5, 10, 25, 100, 'none'];
const DAYS: readonly Choice[] = [1, 7, 30, 'none'];

/** Asks how many accounts a new code is for, and how long it works. */
@Component({
  selector: 'trn-server-admin-new-code-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './new-code-dialog.component.html',
  providers: [provideTranslocoScope('serverAdmin')],
  imports: [
    FormField,
    FormRoot,
    TranslocoDirective,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnSelectComponent,
  ],
})
export class NewCodeDialogComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<NewCodeLimits>>(TrnDialogRef);
  private readonly translate = serverAdminTranslator();
  private readonly model = signal<{ accounts: Choice; days: Choice }>({
    accounts: 1,
    days: 7,
  });

  protected readonly limitsForm = form(this.model);
  protected readonly accountsOptions = computed(() =>
    this.optionsOf(ACCOUNTS, 'accounts', 'noLimit'),
  );
  protected readonly daysOptions = computed(() =>
    this.optionsOf(DAYS, 'days', 'noEnd'),
  );

  protected submitLimits(): void {
    void submit(this.limitsForm, async () => {
      const { accounts, days } = this.model();
      this.dialogRef.close({
        accounts: accounts === 'none' ? null : accounts,
        days: days === 'none' ? null : days,
      });
    });
  }

  protected cancel(): void {
    this.dialogRef.close();
  }

  private optionsOf(
    choices: readonly Choice[],
    field: 'accounts' | 'days',
    noneKey: 'noLimit' | 'noEnd',
  ): readonly TrnSelectOption<Choice>[] {
    const text = this.translate();
    return choices.map((value) => ({
      value,
      label:
        value === 'none'
          ? text(`serverAdmin.codes.new.${noneKey}`)
          : text(`serverAdmin.codes.new.${field}Option`, { count: value }),
      testId: `server-admin-new-code-${field}-${value}`,
    }));
  }
}
