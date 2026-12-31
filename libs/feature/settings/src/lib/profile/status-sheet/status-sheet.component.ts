import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  maxLength,
  readonly,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { isImeKeydown } from '@trinity/util/ui';
import { settingsTranslator } from '../../shared/settings-translator';
import { OwnPresenceEditor } from '../own-presence-editor';
import { MAX_STATUS_LENGTH } from '../presence-choices';
import { SheetSave } from '../sheet-save';

interface StatusModel {
  readonly status: string;
}

/**
 * Settings › Profile › Status message. Open it with the injector of the page that provides
 * `OwnPresenceEditor`.
 */
@Component({
  selector: 'trn-status-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './status-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnDialogActions,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInput,
    TrnSpinnerComponent,
  ],
})
export class StatusSheetComponent {
  private readonly editor = inject(OwnPresenceEditor);
  private readonly translate = settingsTranslator();
  /** The field's own `dirty()` can't tell: it is false while the field is read-only. */
  private isEdited = false;
  /** Follows the current status, which another device can change, until the user types. */
  private readonly model = linkedSignal<string, StatusModel>({
    source: this.editor.selectedStatus,
    computation: (status, previous) =>
      previous && this.isEdited ? previous.value : { status },
  });

  protected readonly maxLength = MAX_STATUS_LENGTH;
  protected readonly save = new SheetSave();
  protected readonly statusForm = form(this.model, (path) => {
    maxLength(path.status, MAX_STATUS_LENGTH);
    readonly(path.status, { when: () => this.save.busy() });
  });
  protected readonly canSave = computed(
    () =>
      this.statusForm().valid() &&
      this.model().status.trim() !== this.editor.selectedStatus(),
  );

  protected onEdit(): void {
    this.isEdited = true;
    this.save.clearError();
  }

  protected clearStatus(input: HTMLInputElement): void {
    if (this.save.busy()) {
      return;
    }
    this.model.set({ status: '' });
    this.onEdit();
    // The clear button leaves the page with the text, and focus would go with it.
    input.focus();
  }

  /** Keeps the Enter that accepts an input-method candidate from submitting the form. */
  protected onEnter(event: Event): void {
    if (isImeKeydown(event)) {
      event.preventDefault();
    }
  }

  protected submitStatus(): void {
    // `saveStatus` writes at once, and a second `run` would ignore its result.
    if (this.save.busy()) {
      return;
    }
    this.save.run(this.editor.saveStatus(this.model().status), {
      formatError: () => this.translate()('settings.presence.saveFailed'),
    });
  }
}
