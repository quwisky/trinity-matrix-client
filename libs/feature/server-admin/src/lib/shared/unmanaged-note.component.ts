import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';

/** Says why accounts and sign-up codes can't be managed on this server. */
@Component({
  selector: 'trn-server-admin-unmanaged-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './unmanaged-note.component.html',
  host: { class: 'block' },
  imports: [TranslocoDirective, TrnButton],
})
export class UnmanagedNoteComponent {
  readonly canRetry = input(false);

  readonly retry = output<void>();
}
