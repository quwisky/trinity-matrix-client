import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import type { TrustService } from '@trinity/data-access/trust';

/** The Security section's encryption card: where this device stands, and the flow that fixes it. */
@Component({
  selector: 'trn-encryption-status-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './encryption-status-group.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnSettingsGroupComponent, TrnButton],
  // The group stays a direct child of the section, as its sibling groups are.
  host: { class: 'contents' },
})
export class EncryptionStatusGroupComponent {
  readonly status = input.required<ReturnType<TrustService['status']>>();
  /** Verified here, but only the device holding the identity can set up recovery. */
  readonly setupElsewhere = input.required<boolean>();
  readonly health = input.required<ReturnType<TrustService['health']>>();

  readonly setUp = output<void>();
  readonly unlock = output<void>();
  readonly resetRecovery = output<void>();
  readonly verifySession = output<void>();
}
