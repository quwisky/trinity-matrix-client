import { computed, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { CanActivateFn, RedirectCommand, Router } from '@angular/router';
import { Observable, filter, map, of, take } from 'rxjs';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';

/**
 * Allows navigation only when an Active Account is live, waiting for Application Runtime
 * to restore the saved Accounts when a navigation arrives before that. An Active Account
 * that restarts, or failed to, is still signed in: its page offers the retry.
 */
export const authGuard: CanActivateFn = (): Observable<
  boolean | RedirectCommand
> => {
  const accounts = inject(AccountRuntimeService);
  const matrix = inject(MatrixClientService);
  const router = inject(Router);
  const login = (): RedirectCommand => {
    const target = matrix.reauthTargets()[0];
    const tree = target
      ? router.createUrlTree(['/login'], { queryParams: { reauth: target } })
      : router.createUrlTree(['/login']);
    // Reload: a retried startup already showing /login must still end its navigation,
    // and a same-URL redirect does not inherit the retry's own onSameUrlNavigation.
    return new RedirectCommand(tree, { onSameUrlNavigation: 'reload' });
  };

  // Never restores: a tab that waits for the session lock must not start the Accounts, and
  // Back or Forward reaches this guard there too.
  const undecided = (): boolean =>
    !accounts.hasActiveAccount() &&
    ['idle', 'restoring', 'cancelled', 'failed'].includes(
      accounts.state().phase,
    );
  const decide = (): boolean | RedirectCommand =>
    accounts.hasActiveAccount() ||
    accounts.activeRestartFailed() ||
    matrix.restarting().size > 0 ||
    login();

  if (!undecided()) return of(decide());
  return toObservable(computed(undecided)).pipe(
    filter((waiting) => !waiting),
    take(1),
    map(decide),
  );
};
