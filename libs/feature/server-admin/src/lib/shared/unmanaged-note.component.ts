import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnInsetGroup } from '@trinity/components/overlay';

/**
 * Says why accounts and sign-up codes can't be managed on this server. Put it in an element with
 * `role="status"` that is there before it: its text changes while `asking`, so the same answer is
 * announced again.
 */
@Component({
  selector: 'trn-server-admin-unmanaged-note',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './unmanaged-note.component.html',
  host: { class: 'block' },
  imports: [
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnInsetGroup,
  ],
})
export class UnmanagedNoteComponent {
  /** Whether Try again has to wait. */
  readonly busy = input(false);
  /** Whether it is being tried again. */
  readonly asking = input(false);

  readonly retry = output<void>();
}
