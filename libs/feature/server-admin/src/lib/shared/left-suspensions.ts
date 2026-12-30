import { Injectable } from '@angular/core';
import type { AdminUser } from '@trinity/data-access/server-admin';
import { Subject } from 'rxjs';

/**
 * Suspensions that finished once their page was left, for the page that shows the same person by
 * then. A subject rather than state, so it can outlive every page.
 */
@Injectable({ providedIn: 'root' })
export class LeftSuspensions {
  readonly finished$ = new Subject<{
    readonly userId: string;
    /** What the server accepted; null when that isn't certain. */
    readonly change: Partial<AdminUser> | null;
  }>();
}
