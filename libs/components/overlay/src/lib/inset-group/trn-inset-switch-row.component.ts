import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TrnSwitchComponent } from '@trinity/components/controls';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { TrnInsetStaticRow } from './trn-inset-group';

/**
 * A row in a `trnInsetGroup` that turns something on or off. The switch shows `checked` until the
 * owner changes it, so an answer of no leaves it as it was.
 */
@Component({
  selector: 'trn-inset-switch-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './trn-inset-switch-row.component.html',
  hostDirectives: [{ directive: TrnInsetStaticRow, inputs: [], outputs: [] }],
  imports: [TrnIconComponent, TrnSwitchComponent],
})
export class TrnInsetSwitchRowComponent {
  readonly switchId = input.required<string>();
  readonly label = input.required<string>();
  readonly hint = input<string | null>(null);
  readonly icon = input<TrnIconName>();
  readonly checked = input.required<boolean>();
  /** Stays focusable; the owner ignores a change meanwhile. */
  readonly busy = input(false);
  readonly disabled = input(false);
  /** The switch's `data-testid`; its id otherwise. */
  readonly testId = input<string>();

  readonly checkedChange = output<boolean>();
}
