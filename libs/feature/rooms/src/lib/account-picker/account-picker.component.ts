import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnLockedSelectionDirective,
} from '@trinity/components/overlay';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { SelectedRoomLibraryService } from '@trinity/data-access/room-library';
import { AccountPickLabelComponent } from '../shared/account-pick-label/account-pick-label.component';
import { type AccountSummary } from '../channel-sidebar/sidebar-user-panel/sidebar-user-panel.component';

/**
 * The "Accounts in view" page of the phone account sheet: the desktop submenu's rows as inset
 * checkboxes. It writes through {@link SelectedRoomLibraryService} directly, not through
 * `RoomsPage`: each tick applies at once and the page stays open, as the submenu does.
 */
@Component({
  selector: 'trn-account-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  templateUrl: './account-picker.component.html',
  styleUrl: './account-picker.component.scss',
  host: { 'data-testid': 'account-picker' },
  imports: [
    TranslocoDirective,
    AccountPickLabelComponent,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnLockedSelectionDirective,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class AccountPickerComponent {
  private readonly selected = inject(SelectedRoomLibraryService);
  private readonly destroyRef = inject(DestroyRef);

  readonly accounts = input<AccountSummary[]>([]);

  /** The account being acted as — always shown, so its row is locked. */
  readonly activeUserId = input<string | null>(null);

  /** First account that can be changed; focus skips the locked active account. */
  readonly firstFocusableAccountId = computed(
    () => this.accounts().find(({ userId }) => !this.isLocked(userId))?.userId,
  );

  isShown(userId: string): boolean {
    return this.selected.view().accountIds.has(userId);
  }

  /**
   * The active account is always shown, so its row is disabled rather than pre-ticked: the
   * service refuses to drop it, and a tickable row that does nothing would drift from state.
   */
  isLocked(userId: string): boolean {
    return userId === this.activeUserId();
  }

  /** Tick or untick an account. Deliberately does NOT close — this is a multi-select. */
  toggle(userId: string): void {
    if (!this.isLocked(userId)) {
      this.selected
        .toggleAccount(userId)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (outcome) => {
            if (outcome.kind !== 'completed') {
              console.error('Could not update the accounts shown');
            }
          },
          error: (err: unknown) =>
            console.error('Could not update the accounts shown', err),
        });
    }
  }
}
