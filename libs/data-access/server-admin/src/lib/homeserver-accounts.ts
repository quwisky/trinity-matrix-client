import { Injectable, inject } from '@angular/core';
import { Observable, catchError, concatMap, map, of, throwError } from 'rxjs';
import type {
  AccountActions,
  NewAccount,
  NewAccountAnswer,
  PasswordResetAnswer,
  ReactivationAnswer,
  SignOutAnswer,
} from './account-actions.model';
import { notSent } from './not-sent';
import { changeOther } from './own-account';
import { userPath, type RawUser } from './raw-user';
import { ServerAdminRequests } from './server-admin-requests.service';
import { splitUserId } from './user-id';
import { UsernameCheck, isNameInUse } from './username-check';

/** Changes accounts through the homeserver, which keeps them itself. */
@Injectable({ providedIn: 'root' })
export class HomeserverAccounts implements AccountActions {
  private readonly requests = inject(ServerAdminRequests);
  private readonly names = inject(UsernameCheck);

  /**
   * Asks whether the name is free, then creates the account once. The request would change the
   * account and password of a name in use. Fails with a {@link ChangeNotSentError} when that
   * question had no answer.
   */
  create(accountId: string, account: NewAccount): Observable<NewAccountAnswer> {
    const { username, displayName, password } = account;
    const userId = `@${username}:${splitUserId(accountId).server}`;
    return this.names.ask(accountId, username).pipe(
      concatMap((name): Observable<NewAccountAnswer> => {
        if (name !== 'free') return of({ kind: name });
        return this.requests
          .send(accountId, 'PUT', userPath(userId), {
            password,
            ...(displayName && { displayname: displayName }),
          })
          .pipe(
            map(() => ({ kind: 'created' as const, userId })),
            // Some servers refuse a name only here, and somebody may just have taken it.
            catchError((error: unknown) =>
              isNameInUse(error)
                ? of({ kind: 'taken' as const })
                : throwError(() => error),
            ),
          );
      }),
    );
  }

  /**
   * Reads the user first: the same request would change the password of an active account, and
   * then nothing is sent. Fails with a {@link ChangeNotSentError} when they could not be read.
   */
  reactivate(
    accountId: string,
    userId: string,
    newPassword: string | null,
  ): Observable<ReactivationAnswer> {
    const path = userPath(userId);
    return changeOther(accountId, userId, () =>
      this.requests.get<RawUser>(accountId, path).pipe(
        catchError(notSent),
        concatMap((user): Observable<ReactivationAnswer> => {
          if (!user.deactivated) return of('already-active');
          return this.requests
            .send(accountId, 'PUT', path, {
              deactivated: false,
              password: newPassword,
            })
            .pipe(map(() => 'reactivated'));
        }),
      ),
    );
  }

  /**
   * A locked user stays signed in but can't use the account. Fails with a
   * {@link ChangeNotSentError} when nothing was sent.
   */
  setLocked(
    accountId: string,
    userId: string,
    locked: boolean,
  ): Observable<void> {
    const path = userPath(userId);
    return this.change(
      accountId,
      userId,
      // Read first: the PUT would create a user who doesn't exist.
      () =>
        this.requests.get(accountId, path).pipe(
          catchError(notSent),
          concatMap(() =>
            this.requests.send(accountId, 'PUT', path, { locked }),
          ),
        ),
    );
  }

  resetPassword(
    accountId: string,
    userId: string,
    change: { newPassword: string; signOutDevices: boolean },
  ): Observable<PasswordResetAnswer> {
    return changeOther(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `/v1/reset_password/${encodeURIComponent(userId)}`,
        {
          new_password: change.newPassword,
          logout_devices: change.signOutDevices,
        },
      ),
    ).pipe(map(() => 'reset'));
  }

  signOutDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<SignOutAnswer> {
    return changeOther(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `${userPath(userId)}/delete_devices`,
        { devices: deviceIds },
      ),
    ).pipe(map(() => 'signed-out'));
  }

  /** Signs the user out of everything, without erasing what they sent. */
  deactivate(accountId: string, userId: string): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `/v1/deactivate/${encodeURIComponent(userId)}`,
        { erase: false },
      ),
    );
  }

  private change(
    accountId: string,
    userId: string,
    request: () => Observable<unknown>,
  ): Observable<void> {
    return changeOther(accountId, userId, request).pipe(map(() => undefined));
  }
}
