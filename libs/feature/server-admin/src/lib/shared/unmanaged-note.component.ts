import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';

/**
 * Says why accounts and sign-up codes can't be managed on this server. Put it in an element with
 * `role="status"` that is there before it: its text changes while `busy`, so the same answer is
 * announced again.
 */
@Component({
  selector: 'trn-server-admin-unmanaged-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './unmanaged-note.component.html',
  host: { class: 'block' },
  imports: [TranslocoDirective, TrnActionAvailability, TrnButton],
})
export class UnmanagedNoteComponent {
  readonly canRetry = input(false);
  /** Whether it is being tried again. */
  readonly busy = input(false);

  readonly retry = output<void>();
}
