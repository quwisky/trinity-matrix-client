import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  type Signal,
} from '@angular/core';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import { AppLockService } from '@trinity/data-access/app-lock';
import { AccountPickLabelComponent } from '../../shared/account-pick-label/account-pick-label.component';
import { unreadBadgeLabel } from '../../shared/unread-badge';
import { type AccountSummary } from '../sidebar-user-panel/sidebar-user-panel.component';

/** What the user picked in the account sheet; the user panel acts on it. */
export type AccountMenuChoice =
  | { readonly kind: 'lock' }
  | { readonly kind: 'switch'; readonly userId: string }
  | { readonly kind: 'reauth'; readonly userId: string }
  | { readonly kind: 'pick-accounts' }
  | { readonly kind: 'add' }
  | { readonly kind: 'logout' };

/**
 * The phone form of the user panel's account menu: the same rows in a bottom sheet. It
 * takes the panel's live signals, so a background restore that finishes while it is open
 * enables its rows, and closes with the user's choice.
 */
@Component({
  selector: 'trn-account-menu-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AccountPickLabelComponent,
    TrnActionAvailability,
    TrnBadge,
    TrnButton,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
  templateUrl: './account-menu-sheet.component.html',
})
export class AccountMenuSheetComponent {
  private readonly ref = inject<TrnDialogRef<AccountMenuChoice>>(TrnDialogRef);
  private readonly appLock = inject(AppLockService);

  protected readonly appLockOn = this.appLock.enabled;
  protected readonly appName = this.appLock.appName;
  protected readonly badgeLabel = unreadBadgeLabel;
  protected readonly restoringReason = 'Loading…';

  readonly accounts = input.required<Signal<AccountSummary[]>>();
  readonly activeUserId = input.required<Signal<string | null>>();
  readonly reauthAccounts = input.required<Signal<readonly string[]>>();
  readonly accountsRestoring = input.required<Signal<boolean>>();

  protected choose(choice: AccountMenuChoice): void {
    this.ref.close(choice);
  }
}
