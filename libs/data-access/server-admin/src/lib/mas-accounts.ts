import { Injectable, inject, untracked } from '@angular/core';
import {
  EMPTY,
  Observable,
  catchError,
  concatMap,
  filter,
  forkJoin,
  interval,
  map,
  merge,
  mergeMap,
  of,
  startWith,
  take,
  throwError,
  timeout,
} from 'rxjs';
import type {
  AccountActions,
  NewAccount,
  NewAccountAnswer,
  PasswordResetAnswer,
  ReactivationAnswer,
  SignOutAnswer,
} from './account-actions.model';
import { MasAdminRequests, isMasError } from './mas-admin-requests.service';
import { MasUserSessions } from './mas-user-sessions';
import { MasUsers, type MasUser } from './mas-users';
import { notSent } from './not-sent';
import { changeOther } from './own-account';
import { userPath, type RawUser } from './raw-user';
import {
  ChangeNotConfirmedError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { splitUserId } from './user-id';
import { UsernameCheck } from './username-check';

interface RawCreated {
  readonly data?: { readonly id?: unknown } | null;
}

type PasswordFailure = Extract<
  NewAccountAnswer,
  { readonly kind: 'created-without-password' }
>['password'];

const READ_AGAIN_MS = 1_000;
const CONFIRM_TIMEOUT_MS = 10_000;

/**
 * Changes accounts through the sign-in service (MAS), which keeps them and tells the homeserver
 * a little later. So a change is done only once the homeserver shows it, and fails with a
 * {@link ChangeNotConfirmedError} when it doesn't in time. No change is sent twice.
 */
@Injectable({ providedIn: 'root' })
export class MasAccounts implements AccountActions {
  private readonly mas = inject(MasAdminRequests);
  private readonly masUsers = inject(MasUsers);
  private readonly masSessions = inject(MasUserSessions);
  private readonly homeserver = inject(ServerAdminRequests);
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly names = inject(UsernameCheck);

  create(accountId: string, account: NewAccount): Observable<NewAccountAnswer> {
    return this.names
      .ask(accountId, account.username)
      .pipe(
        concatMap((name) =>
          name === 'free'
            ? this.createFree(accountId, account)
            : of({ kind: name }),
        ),
      );
  }

  /** Sets the password first, so that a refused one leaves the account as it was. */
  reactivate(
    accountId: string,
    userId: string,
    newPassword: string | null,
  ): Observable<ReactivationAnswer> {
    return changeOther(accountId, userId, () =>
      this.readBoth(accountId, userId).pipe(
        concatMap(({ masUser, isActive }): Observable<ReactivationAnswer> => {
          if (isActive) return of('already-active');
          const path = masUserPath(masUser.id);
          return this.setPassword(accountId, path, newPassword).pipe(
            catchError(notSent),
            concatMap(() => this.sendReactivation(accountId, path)),
            concatMap(() =>
              this.untilHomeserver(
                accountId,
                userId,
                ({ deactivated }) => !deactivated,
              ),
            ),
            map(() => 'reactivated'),
          );
        }),
      ),
    );
  }

  setLocked(
    accountId: string,
    userId: string,
    locked: boolean,
  ): Observable<void> {
    return this.changeKnown(accountId, userId, (path) =>
      this.mas
        .post(accountId, `${path}/${locked ? 'lock' : 'unlock'}`)
        .pipe(
          concatMap(() =>
            this.untilHomeserver(
              accountId,
              userId,
              (user) => !!user.locked === locked,
            ),
          ),
        ),
    );
  }

  resetPassword(
    accountId: string,
    userId: string,
    change: { newPassword: string; signOutDevices: boolean },
  ): Observable<PasswordResetAnswer> {
    return this.changeKnown(accountId, userId, (path, masId) =>
      this.setPassword(accountId, path, change.newPassword).pipe(
        concatMap(() =>
          change.signOutDevices
            ? this.signOutEverywhere(accountId, userId, masId)
            : of('reset' as const),
        ),
      ),
    );
  }

  /** Fails as unconfirmed once it may have ended a session, which signs a device out as well. */
  signOutDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<SignOutAnswer> {
    return changeOther(accountId, userId, () =>
      this.masSessions.endDevices(accountId, userId, deviceIds).pipe(
        concatMap((sessions) =>
          this.deleteDevices(accountId, userId, deviceIds).pipe(
            map(() => (sessions === 'failed' ? 'may-return' : 'signed-out')),
            catchError((error: unknown) =>
              throwError(() =>
                sessions === 'unknown-account'
                  ? error
                  : new ChangeNotConfirmedError(),
              ),
            ),
          ),
        ),
      ),
    );
  }

  deactivate(accountId: string, userId: string): Observable<void> {
    return this.changeKnown(accountId, userId, (path) =>
      this.mas
        // Without this the service also erases what the person sent.
        .post(accountId, `${path}/deactivate`, { skip_erase: true })
        .pipe(
          concatMap(() =>
            this.untilHomeserver(
              accountId,
              userId,
              ({ deactivated }) => !!deactivated,
            ),
          ),
        ),
    );
  }

  private createFree(
    accountId: string,
    { username, displayName, password }: NewAccount,
  ): Observable<NewAccountAnswer> {
    const userId = `@${username}:${splitUserId(accountId).server}`;
    return this.mas
      .post<RawCreated | null>(accountId, '/users', {
        username,
        ...(displayName && { displayname: displayName }),
      })
      .pipe(
        concatMap((created) =>
          this.setFirstPassword(accountId, created?.data?.id, password),
        ),
        concatMap((failure): Observable<NewAccountAnswer> => {
          const known = this.untilHomeserver(
            accountId,
            userId,
            ({ name }) => name === userId,
          );
          if (failure === null) {
            return known.pipe(map(() => ({ kind: 'created', userId })));
          }
          const answer: NewAccountAnswer = {
            kind: 'created-without-password',
            userId,
            password: failure,
          };
          return known.pipe(
            map(() => answer),
            // That it has no password matters more than that the homeserver is late.
            catchError(() => of(answer)),
          );
        }),
        // Only creating can fail so: the steps after it word their own failures.
        catchError((error: unknown) => {
          const refusal = nameRefusal(error);
          return refusal ? of({ kind: refusal }) : throwError(() => error);
        }),
      );
  }

  /** Null when nothing went wrong. */
  private setFirstPassword(
    accountId: string,
    masId: unknown,
    password: string | null,
  ): Observable<PasswordFailure | null> {
    if (password === null) return of(null);
    if (typeof masId !== 'string') return of('failed');
    return this.setPassword(accountId, masUserPath(masId), password).pipe(
      map(() => null),
      catchError((error: unknown) => of(passwordFailure(error))),
    );
  }

  /** Sends nothing for null. */
  private setPassword(
    accountId: string,
    path: string,
    password: string | null,
  ): Observable<unknown> {
    return password === null
      ? of(null)
      : this.mas.post(accountId, `${path}/set-password`, { password });
  }

  private sendReactivation(
    accountId: string,
    path: string,
  ): Observable<unknown> {
    return this.mas.post(accountId, `${path}/reactivate`).pipe(
      catchError((error: unknown) =>
        // The service changes nothing when it says it failed, a 500 included.
        throwError(() =>
          isMasError(error) ? new ServerAdminError('refused') : error,
        ),
      ),
    );
  }

  private signOutEverywhere(
    accountId: string,
    userId: string,
    masId: string,
  ): Observable<PasswordResetAnswer> {
    return this.masSessions.endAll(accountId, masId).pipe(
      concatMap((sessions) =>
        this.deleteAllDevices(accountId, userId).pipe(
          map(() => (sessions === 'ended' ? 'reset' : 'devices-remain')),
          catchError(() => of('devices-remain' as const)),
        ),
      ),
    );
  }

  private deleteAllDevices(
    accountId: string,
    userId: string,
  ): Observable<unknown> {
    return this.homeserver
      .get<{ readonly devices: readonly { readonly device_id: string }[] }>(
        accountId,
        `${userPath(userId)}/devices`,
      )
      .pipe(
        map(({ devices }) => devices.map(({ device_id }) => device_id)),
        concatMap((ids) =>
          ids.length ? this.deleteDevices(accountId, userId, ids) : of(null),
        ),
      );
  }

  /** Signs them out at once. */
  private deleteDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<unknown> {
    return this.homeserver.send(
      accountId,
      'POST',
      `${userPath(userId)}/delete_devices`,
      { devices: deviceIds },
    );
  }

  /** `change` gets the path of the account in the service, and its ID there. */
  private changeKnown<T>(
    accountId: string,
    userId: string,
    change: (path: string, masId: string) => Observable<T>,
  ): Observable<T> {
    return changeOther(accountId, userId, () =>
      this.findKnown(accountId, userId).pipe(
        catchError(notSent),
        concatMap(({ id }) => change(masUserPath(id), id)),
      ),
    );
  }

  private readBoth(
    accountId: string,
    userId: string,
  ): Observable<{ readonly masUser: MasUser; readonly isActive: boolean }> {
    return forkJoin([
      this.findKnown(accountId, userId),
      this.homeserver.get<RawUser>(accountId, userPath(userId)),
    ]).pipe(
      map(([masUser, user]) => ({
        masUser,
        isActive: !masUser.deactivated && !user.deactivated,
      })),
      catchError(notSent),
    );
  }

  private findKnown(accountId: string, userId: string): Observable<MasUser> {
    return this.masUsers.find(accountId, userId).pipe(
      map((user) => {
        if (!user) throw new ServerAdminError('not-found');
        return user;
      }),
    );
  }

  /**
   * Reads the user at once and then every second, until the homeserver shows the change. Gives up
   * when the access ends: the reads would then go out as the chat account, and be refused.
   */
  private untilHomeserver(
    accountId: string,
    userId: string,
    shows: (user: RawUser) => boolean,
  ): Observable<void> {
    return merge(interval(READ_AGAIN_MS), this.sessions.ended$).pipe(
      startWith(null),
      // Not one after the other: a read that hangs must not hold up the next.
      mergeMap(() =>
        untracked(() => this.sessions.sessionOf(accountId))
          ? this.homeserver.get<RawUser>(accountId, userPath(userId)).pipe(
              filter(shows),
              catchError(() => EMPTY),
            )
          : throwError(() => new ChangeNotConfirmedError()),
      ),
      take(1),
      map(() => undefined),
      timeout({
        first: CONFIRM_TIMEOUT_MS,
        with: () => throwError(() => new ChangeNotConfirmedError()),
      }),
    );
  }
}

function masUserPath(masId: string): string {
  return `/users/${encodeURIComponent(masId)}`;
}

function nameRefusal(error: unknown): 'taken' | 'refused' | null {
  if (!(error instanceof ServerAdminError)) return null;
  if (error.failure === 'conflict') return 'taken';
  // These two are about the admin's request, as for `UsernameCheck`.
  const isAboutName = error.httpStatus !== 403 && error.httpStatus !== 429;
  return error.failure === 'refused' && isAboutName ? 'refused' : null;
}

function passwordFailure(error: unknown): PasswordFailure {
  if (error instanceof ServerAdminError) {
    return error.failure === 'weak-password' ? 'refused' : 'failed';
  }
  return isMasError(error) ? 'failed' : 'uncertain';
}
