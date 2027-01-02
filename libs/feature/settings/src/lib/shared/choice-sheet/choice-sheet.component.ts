import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  type Type,
  inject,
  input,
} from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
} from '@trinity/components/overlay';

export interface Choice<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  /** Draws a coloured dot before the label. */
  readonly dotClass?: string;
  readonly testId: string;
}

/** The choices of one setting. Closes with the pressed value and changes nothing. */
@Component({
  selector: 'trn-choice-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './choice-sheet.component.html',
  imports: [
    NgComponentOutlet,
    TrnButton,
    TrnDialogShellComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
  ],
})
export class ChoiceSheetComponent {
  protected readonly sheet = inject<TrnDialogRef<string>>(TrnDialogRef);

  readonly title = input.required<string>();
  readonly choices = input.required<readonly Choice[]>();
  /** The value that is set when the sheet opens. */
  readonly current = input.required<string>();
  /** Shown below the choices. */
  readonly footer = input<Type<unknown> | null>(null);
}
