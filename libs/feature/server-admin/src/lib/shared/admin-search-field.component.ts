import {
  ChangeDetectionStrategy,
  Component,
  input,
  model,
} from '@angular/core';
import { TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';

/** The field a list is searched with. A button in its content goes over the end of the field. */
@Component({
  selector: 'trn-server-admin-search-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-search-field.component.html',
  host: { class: 'relative mb-2 block has-[button]:[&_input]:pe-12' },
  imports: [TrnIconComponent, TrnInput],
})
export class AdminSearchFieldComponent {
  readonly value = model.required<string>();
  /** The placeholder and the accessible name. */
  readonly label = input.required<string>();
  /** The input's `data-testid`. */
  readonly testId = input.required<string>();
}
