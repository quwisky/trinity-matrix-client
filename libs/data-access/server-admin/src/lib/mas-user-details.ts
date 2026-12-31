import { Injectable, inject } from '@angular/core';
import {
  Observable,
  catchError,
  forkJoin,
  map,
  of,
  shareReplay,
  throwError,
  timeout,
} from 'rxjs';
import type { AdminPage } from './admin-page.model';
import type { AdminSession } from './admin-session-client';
import type { AdminUser, AdminUserSummary } from './admin-user.model';
import { reportMasFailure } from './mas-admin-requests.service';
import { MasUsers } from './mas-users';
import { ServerAdminError } from './server-admin-error';
import { splitUserId } from './user-id';

/** Longer than this, a list of users is shown without its admin marks. */
const MARKS_TIMEOUT_MS = 5_000;
/** Longer than this, a user is shown as the homeserver knows them. */
const USER_TIMEOUT_MS = 10_000;

/** Adds what only the sign-in service (MAS) knows about users to what the homeserver says. */
@Injectable({ providedIn: 'root' })
export class MasUserDetails {
  private readonly masUsers = inject(MasUsers);
  /** The admins read with the first page of a list, for its later pages. */
  private readonly admins = new WeakMap<
    AdminSession,
    Observable<ReadonlySet<string>>
  >();

  /** Marks the admins on a page of users. They are read again with each first page. */
  markAdmins(
    accountId: string,
    session: AdminSession,
    page: Observable<AdminPage<AdminUserSummary>>,
    isFirstPage: boolean,
  ): Observable<AdminPage<AdminUserSummary>> {
    const known = isFirstPage ? undefined : this.admins.get(session);
    const admins = known ?? this.readAdmins(accountId);
    this.admins.set(session, admins);
    return forkJoin([page, admins]).pipe(
      map(([{ items, next }, usernames]) => ({
        items: items.map((user) => ({
          ...user,
          admin: usernames.has(splitUserId(user.userId).localpart),
        })),
        next,
      })),
    );
  }

  /**
   * Fails only if `user` does. Not as `not-found` for an account the service has: it tells the
   * homeserver a little later.
   */
  complete(
    accountId: string,
    userId: string,
    user: Observable<AdminUser>,
  ): Observable<AdminUser> {
    const found = this.masUsers.find(accountId, userId).pipe(
      timeout(USER_TIMEOUT_MS),
      catchError((error: unknown) => {
        reportMasFailure("load a user's sign-in account", error);
        return of('unreachable' as const);
      }),
    );
    const known = user.pipe(
      catchError((error: unknown) =>
        error instanceof ServerAdminError && error.failure === 'not-found'
          ? of(error)
          : throwError(() => error),
      ),
    );
    return forkJoin([known, found]).pipe(
      map(([user, masUser]): AdminUser => {
        if (user instanceof ServerAdminError) {
          throw masUser === 'unreachable' || !masUser
            ? user
            : new Error("The homeserver doesn't have this account yet.");
        }
        if (masUser === 'unreachable') {
          return { ...user, manageable: 'unreachable' };
        }
        if (!masUser) return { ...user, manageable: 'unknown' };
        return {
          ...user,
          admin: masUser.admin,
          // Another tool may have changed only one of the two.
          locked: user.locked || masUser.locked,
          deactivated: user.deactivated || masUser.deactivated,
          manageable: 'yes',
        };
      }),
    );
  }

  /** Never fails: without an answer nobody is marked. */
  private readAdmins(accountId: string): Observable<ReadonlySet<string>> {
    return this.masUsers.admins(accountId).pipe(
      timeout(MARKS_TIMEOUT_MS),
      catchError((error: unknown) => {
        reportMasFailure('load server admins', error);
        return of(new Set<string>());
      }),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }
}
