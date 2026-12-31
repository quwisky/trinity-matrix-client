import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { FormField, FormRoot, form, readonly } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { isImeKeydown } from '@trinity/util/ui';
import { SheetSave } from '../sheet-save';

/** Settings › Profile › Display name. */
@Component({
  selector: 'trn-name-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './name-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnDialogActions,
    TrnDialogShellComponent,
    TrnInput,
    TrnSpinnerComponent,
  ],
})
export class NameSheetComponent {
  private readonly identity = inject(IdentityService);
  private readonly model = linkedSignal(() => ({ name: this.name() }));

  protected readonly save = new SheetSave();
  protected readonly nameForm = form(this.model, (path) => {
    readonly(path.name, { when: () => this.save.busy() });
  });
  protected readonly isChanged = computed(
    () => this.model().name.trim() !== this.name().trim(),
  );

  /** The saved name. */
  readonly name = input.required<string>();

  /** Keeps the Enter that accepts an input-method candidate from submitting the form. */
  protected onEnter(event: Event): void {
    if (isImeKeydown(event)) {
      event.preventDefault();
    }
  }

  protected submitName(): void {
    this.save.run(this.identity.setDisplayName(this.model().name));
  }
}
