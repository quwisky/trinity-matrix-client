import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnInsetStaticRow,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import type { ContactAddress } from '@trinity/data-access/contact-addresses';
import { take, takeUntil } from 'rxjs';
import { PageFocus } from '../../shared/page-focus';
import { SettingsRetryComponent } from '../../shared/settings-retry/settings-retry.component';
import { ShownAccount } from '../../shared/shown-account';
import { AddressSheetComponent } from '../address-sheet/address-sheet.component';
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

/** The attribute that tells a row's address. */
const ADDRESS = 'data-address';

/**
 * Settings › Account › Email addresses, Phone numbers and Finding you: the account's 3PIDs, each
 * in a sheet of its own, and the identity server. Only for an account whose server manages them;
 * the page provides `PageFocus`.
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
    SettingsRetryComponent,
    TrnButton,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnInsetStaticRow,
    TrnSettingsGroupComponent,
  ],
})
export class EmailAddressesGroupComponent {
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly account = inject(ShownAccount);
  private readonly focus = inject(PageFocus);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly errorLine = viewChild<ElementRef<HTMLElement>>('errorLine');

  protected readonly state = inject(ContactAddressesState);
  protected readonly hostOf = hostOf;
  protected readonly shownAddress = shownAddress;
  /** False when an address's sheet would be empty. */
  protected readonly opensSheets = computed(
    () =>
      this.state.canChange() || this.state.identity()?.choice.kind === 'set',
  );

  constructor() {
    this.focus.followRow(
      computed(() => [this.state.emails(), this.state.phones()]),
      ADDRESS,
    );
    // Takes the focus of a "Try again" that worked to the identity server row.
    this.focus.followRow(
      computed(() => [this.state.identity(), this.state.identityError()]),
      'data-focus-key',
    );
    effect(() => {
      if (this.state.error()) {
        this.focus.scrollIntoView(() => this.errorLine()?.nativeElement);
      }
    });
  }

  protected openSheet(address: ContactAddress): void {
    const accountId = this.state.accountId();
    if (!accountId) return;
    this.state.clearError();
    const ref = this.surfaces.open<'remove' | null, AddressSheetComponent>(
      AddressSheetComponent,
      {
        // At large text sizes, focus on the first row would scroll the title out of sight.
        autoFocus: 'dialog',
        injector: this.injector,
        inputs: { address: address.address },
      },
    );
    this.account
      .switchedFrom(accountId)
      .pipe(takeUntil(ref.closed))
      .subscribe(() => ref.close(null));
    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((answer) => {
      this.focus.focusRowBy(ADDRESS, address.address);
      if (answer === 'remove') {
        this.state.remove(address);
      }
    });
  }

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
