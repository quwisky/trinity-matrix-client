import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { asapScheduler, finalize, scheduled, switchMap } from 'rxjs';
import { AccountPickerComponent } from './account-picker.component';
import { type AccountSummary } from '../channel-sidebar/sidebar-user-panel/sidebar-user-panel.component';

/** The accounts to list, and which one is being acted as. */
export interface AccountPickerOptions {
  accounts: AccountSummary[];
  activeUserId: string | null;
}

/**
 * Presents {@link AccountPickerComponent}, the phone and narrow-layout stand-in for the user
 * panel's "Accounts in view" submenu, raised from the account sheet. Presentation only: the dialog applies each tick itself, so
 * there is no result. Mirrors {@link ReactionsDialogService}, including the re-entrancy
 * guard that makes a repeat trigger a no-op.
 */
@Injectable({ providedIn: 'root' })
export class AccountPickerService {
  private readonly dialog = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private showing = false;

  /** Show the picker until it is dismissed. */
  open({ accounts, activeUserId }: AccountPickerOptions): void {
    if (this.showing) {
      return; // already open — ignore the repeat trigger
    }
    this.showing = true;
    // Yield before presenting so the account sheet that raised this has finished closing and
    // handed focus back to the user-panel button; the picker captures that as its restore target.
    scheduled([undefined], asapScheduler)
      .pipe(
        switchMap(() =>
          this.dialog.openAndWait$<void, AccountPickerComponent>(
            AccountPickerComponent,
            {
              inputs: { accounts, activeUserId },
              // Land on the first changeable account rather than the locked active row or
              // CDK's first tabbable element, which is the Done button when none can change.
              autoFocus: '[data-autofocus]',
            },
          ),
        ),
        finalize(() => (this.showing = false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({ error: () => undefined });
  }
}
