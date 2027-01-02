import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnInsetSwitchRowComponent,
} from '@trinity/components/overlay';
import { mediumOf } from '@trinity/data-access/contact-addresses';
import { ContactAddressesState } from '../email-addresses/contact-addresses-state';
import { hostOf, shownAddress } from '../email-addresses/email-addresses.copy';

/**
 * Settings › Account: everything about one email address or phone number. It closes with
 * `'remove'`, or with null once the address has left the list. The opener provides
 * `ContactAddressesState`.
 */
@Component({
  selector: 'trn-address-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './address-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnDialogShellComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnInsetSwitchRowComponent,
  ],
})
export class AddressSheetComponent {
  private readonly sheet = inject<TrnDialogRef<'remove' | null>>(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly state = inject(ContactAddressesState);
  protected readonly shown = computed(() => shownAddress(this.address()));
  protected readonly isPhone = computed(
    () => mediumOf(this.address()) === 'msisdn',
  );
  protected readonly isBusy = computed(
    () =>
      this.state.busyAddresses().has(this.address()) || this.state.serverBusy(),
  );
  /** The identity server that can let people find the address; null without one. */
  protected readonly identityServer = computed(() => {
    const identity = this.state.identity();
    return identity?.choice.kind === 'set'
      ? { host: hostOf(identity.choice.url), failed: identity.failed }
      : null;
  });

  readonly address = input.required<string>();

  constructor() {
    const isListed = computed(() =>
      [...this.state.emails(), ...this.state.phones()].some(
        ({ address }) => address === this.address(),
      ),
    );
    effect(() => {
      if (!isListed()) {
        this.sheet.close(null);
      }
    });
  }

  protected toggle(on: boolean): void {
    this.state.toggle(this.address(), on, () => !this.destroyRef.destroyed);
  }

  protected remove(): void {
    this.sheet.close('remove');
  }
}
