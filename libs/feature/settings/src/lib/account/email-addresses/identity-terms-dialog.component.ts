import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import type { IdentityPolicy } from '@trinity/data-access/contact-addresses';

/** Settings › Account › Email addresses: the terms an identity server wants accepted. Closes with `true` on Accept. */
@Component({
  selector: 'trn-identity-terms-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './identity-terms-dialog.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
})
export class IdentityTermsDialogComponent {
  private readonly ref = inject(TrnDialogRef, { optional: true });

  readonly host = input.required<string>();
  readonly policies = input.required<readonly IdentityPolicy[]>();

  close(accepted = false): void {
    if (accepted) this.ref?.close(true);
    else this.ref?.close();
  }
}
