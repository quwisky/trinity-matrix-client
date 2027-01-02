import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { commonTranslator } from '@trinity/runtime/i18n';
import { TrnButton } from '../../button/trn-button';

/** Says that something could not be loaded, and offers to try again. */
@Component({
  selector: 'trn-load-failed',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TrnButton],
  templateUrl: './load-failed.component.html',
  host: {
    class:
      'flex flex-col items-center gap-3 p-4 text-center text-[length:var(--trinity-type-body-size)]',
    'data-testid': 'picker-failed',
  },
})
export class LoadFailedComponent {
  protected readonly t = commonTranslator();

  readonly message = input.required<string>();
  readonly retry = output<void>();
}
