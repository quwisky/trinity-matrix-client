import { inject } from '@angular/core';
import { CanActivateFn, RedirectCommand, Router } from '@angular/router';
import { SessionStorageService } from '@trinity/platform-native';
import { map } from 'rxjs';

/**
 * Turns the address a Web Push notification starts Trinity at (push-worker.js), which names the
 * account by its push tag, into the account's own. A tag no account has opens only the app: the
 * room must never open in another account.
 */
export const pushAccountGuard: CanActivateFn = (route, state) => {
  const tag = route.queryParamMap.get('push');
  if (tag === null) return true;
  const router = inject(Router);
  return inject(SessionStorageService)
    .accountTagged(tag)
    .pipe(
      map((accountId) => {
        const target = router.parseUrl(accountId ? state.url : '/rooms');
        target.queryParams = accountId ? { account: accountId } : {};
        return new RedirectCommand(target, { replaceUrl: true });
      }),
    );
};
