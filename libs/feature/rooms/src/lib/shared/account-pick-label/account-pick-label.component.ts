import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { AvatarComponent, TrnBadge } from '@trinity/components/generic-content';
import { type IdentityProfile } from '@trinity/data-access/identity';
import { initialOf } from '@trinity/util/matrix';

/**
 * The avatar, name and Matrix ID of an account in an "Accounts in view" row. Shared by
 * the account-picker dialog and the user panel's submenu so both draw one account the same.
 */
@Component({
  selector: 'trn-account-pick-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarComponent, TrnBadge],
  templateUrl: './account-pick-label.component.html',
  styleUrl: './account-pick-label.component.scss',
})
export class AccountPickLabelComponent {
  readonly account = input.required<IdentityProfile>();
  /** The account is always included, so the row says so. */
  readonly locked = input(false);
  /** This account's device here is unverified, so the option says so. */
  readonly unverified = input(false);
  /** Still restoring in the background; the row's own description announces it. */
  readonly restoring = input(false);
  /** The server signed this account out: it reads "Signed out" and its avatar draws from the Matrix ID. */
  readonly signedOut = input(false);
  readonly name = computed(() =>
    this.signedOut() ? 'Signed out' : this.account().displayName,
  );
  readonly initial = computed(() =>
    initialOf(
      this.signedOut() ? this.account().userId : this.account().displayName,
    ),
  );
}
