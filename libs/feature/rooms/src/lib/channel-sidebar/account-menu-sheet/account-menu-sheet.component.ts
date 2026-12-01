import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  input,
  signal,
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
import { AccountPickerComponent } from '../../account-picker/account-picker.component';
import { AccountPickLabelComponent } from '../../shared/account-pick-label/account-pick-label.component';
import { unreadBadgeLabel } from '../../shared/unread-badge';
import { type AccountSummary } from '../sidebar-user-panel/sidebar-user-panel.component';

/** What the user picked in the account sheet; the user panel acts on it. */
export type AccountMenuChoice =
  | { readonly kind: 'lock' }
  | { readonly kind: 'switch'; readonly userId: string }
  | { readonly kind: 'reauth'; readonly userId: string }
  | { readonly kind: 'add' }
  | { readonly kind: 'logout' };

/**
 * The phone form of the user panel's account menu: the same rows in a bottom sheet. It
 * takes the panel's live signals, so a background restore that finishes while it is open
 * enables its rows, and closes with the user's choice. "Accounts in view" opens in place,
 * with Back, as a settings section does.
 */
@Component({
  selector: 'trn-account-menu-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AccountPickerComponent,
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected readonly appLockOn = this.appLock.enabled;
  protected readonly appName = this.appLock.appName;
  protected readonly badgeLabel = unreadBadgeLabel;
  protected readonly restoringReason = 'Loading…';
  protected readonly view = signal<'menu' | 'accounts'>('menu');

  readonly accounts = input.required<Signal<AccountSummary[]>>();
  readonly activeUserId = input.required<Signal<string | null>>();
  readonly reauthAccounts = input.required<Signal<readonly string[]>>();
  readonly accountsRestoring = input.required<Signal<boolean>>();

  protected choose(choice: AccountMenuChoice): void {
    this.ref.close(choice);
  }

  /** Swap pages, then focus the page's natural start, since the row that had focus is gone. */
  protected show(view: 'menu' | 'accounts'): void {
    this.view.set(view);
    const target =
      view === 'accounts'
        ? '[data-testid="account-picker"] [data-autofocus]'
        : '[data-testid="show-accounts"]';
    afterNextRender(
      () => this.host.nativeElement.querySelector<HTMLElement>(target)?.focus(),
      { injector: this.injector },
    );
  }
}
