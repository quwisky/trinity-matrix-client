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
import { TrnSettingsRowComponent } from '@trinity/components/overlay';

/**
 * A row in a `trnInsetGroup` that turns something on or off. The switch shows `checked` until the
 * owner changes it, so an answer of no leaves it as it was.
 */
@Component({
  selector: 'trn-server-admin-switch-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-switch-row.component.html',
  host: {
    class: 'flex items-center gap-[min(1rem,16px)] px-[min(1rem,16px)]',
  },
  imports: [TrnIconComponent, TrnSettingsRowComponent, TrnSwitchComponent],
})
export class AdminSwitchRowComponent {
  /** The switch's element ID and `data-testid`. */
  readonly switchId = input.required<string>();
  readonly icon = input.required<TrnIconName>();
  readonly label = input.required<string>();
  readonly hint = input.required<string>();
  readonly checked = input.required<boolean>();
  /** The switch stays focusable; the owner ignores a change meanwhile. */
  readonly busy = input.required<boolean>();

  readonly checkedChange = output<boolean>();
}
