import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnSwitchComponent } from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { take } from 'rxjs';
import { ShownAccount } from '../../shared/shown-account';
import {
  AddEmailDialogComponent,
  type AddEmailClosed,
} from './add-email-dialog.component';
import {
  AddPhoneDialogComponent,
  type AddPhoneClosed,
} from './add-phone-dialog.component';
import { ContactAddressesState } from './contact-addresses-state';
import { hostOf, shownAddress } from './email-addresses.copy';
import { IdentityServerRowComponent } from './identity-server-row.component';

/**
 * Settings › Account › Email addresses and Phone numbers: list, add and remove the account's
 * 3PIDs. Only for an account whose server manages them.
 */
@Component({
  selector: 'trn-email-addresses-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './email-addresses-group.component.html',
  providers: [
    provideTranslocoScope('settings'),
    ContactAddressesState,
    ShownAccount,
  ],
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    IdentityServerRowComponent,
    TrnButton,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    TrnSwitchComponent,
  ],
})
export class EmailAddressesGroupComponent {
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly state = inject(ContactAddressesState);
  protected readonly hostOf = hostOf;
  protected readonly shownAddress = shownAddress;

  protected add(): void {
    const accountId = this.state.accountId();
    if (!accountId) return;
    this.surfaces
      .open<AddEmailClosed, AddEmailDialogComponent>(AddEmailDialogComponent, {
        ariaDescribedBy: 'add-email-body',
        autoFocus: '[data-autofocus]',
        inputs: { accountId },
        dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
      })
      .closed.pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result?.kind === 'added') {
          this.state.added(accountId, result.email);
        }
      });
  }

  protected addPhone(): void {
    const accountId = this.state.accountId();
    if (!accountId) return;
    this.surfaces
      .open<AddPhoneClosed, AddPhoneDialogComponent>(AddPhoneDialogComponent, {
        ariaDescribedBy: 'add-phone-body',
        autoFocus: '[data-autofocus]',
        inputs: { accountId },
        dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
      })
      .closed.pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => {
        if (result?.kind === 'added') {
          this.state.added(accountId, result.number);
        }
      });
  }
}
