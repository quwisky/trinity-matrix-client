import { Injectable, inject, untracked } from '@angular/core';
import { MatrixError } from 'matrix-js-sdk';
import {
  Observable,
  catchError,
  concatMap,
  defer,
  finalize,
  map,
  of,
  throwError,
} from 'rxjs';
import {
  PAGE_SIZE,
  nextPage,
  type AdminPage,
  type RawNextPage,
} from './admin-page.model';
import { changeOther } from './own-account';
import { ChangeNotSentError, ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { visibleName } from './visible-name';

export interface AdminUserSummary {
  readonly userId: string;
  readonly displayName: string | null;
  readonly avatarMxc: string | null;
  readonly admin: boolean;
  readonly locked: boolean;
  readonly deactivated: boolean;
}

export interface AdminUser extends AdminUserSummary {
  /** Null when the server doesn't say. */
  readonly suspended: boolean | null;
  /** In milliseconds. */
  readonly createdAt: number | null;
  /** The bridge that manages the account. */
  readonly bridgeId: string | null;
}

export interface AdminDevice {
  readonly deviceId: string;
  readonly name: string | null;
  /** In milliseconds. */
  readonly lastSeenAt: number | null;
}

export interface NewAccount {
  readonly username: string;
  /** Empty for none. */
  readonly displayName: string;
  readonly password: string;
}

/**
 * `taken` and `refused` are about the username; nothing was created then. `under-way` is about
 * an earlier request for the same account that has no answer yet; nothing was sent then.
 */
export type NewAccountAnswer =
  | { readonly kind: 'created'; readonly userId: string }
  | { readonly kind: 'taken' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'under-way' };

/** `under-way` as in {@link NewAccountAnswer}. */
export type ReactivationAnswer = 'reactivated' | 'already-active' | 'under-way';

type NameAnswer = 'free' | 'taken' | 'refused';

interface RawUser {
  readonly name: string;
  readonly displayname?: string | null;
  readonly avatar_url?: string | null;
  readonly admin?: boolean | number;
  readonly locked?: boolean;
  readonly deactivated?: boolean | number;
  readonly suspended?: boolean;
  /** In seconds about one user, in milliseconds in the list of users. */
  readonly creation_ts?: number | null;
  readonly appservice_id?: string | null;
}

interface RawDevice {
  readonly device_id: string;
  readonly display_name?: string | null;
  readonly last_seen_ts?: number | null;
}

/** The accounts on a homeserver. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminUsersService {
  private readonly requests = inject(ServerAdminRequests);
  private readonly sessions = inject(ServerAdminSessionsService);
  /** The IDs of the accounts being created or reactivated, in lower case as the server has them. */
  private readonly underWay = new Set<string>();

  users(
    accountId: string,
    query: { search: string; deactivated: boolean; from: string | null },
  ): Observable<AdminPage<AdminUserSummary>> {
    const { deactivated, from } = query;
    const name = searchedName(query.search, accountId);
    return defer(() => {
      const session = untracked(() => this.sessions.sessionOf(accountId));
      return this.requests.get<
        RawNextPage & { readonly users: readonly RawUser[] }
      >(accountId, '/v3/users', {
        limit: PAGE_SIZE,
        // The server leaves locked users out unless asked, and they must stay findable.
        locked: true,
        ...(name && { name }),
        // With MAS, Synapse refuses a list that may have guests in it.
        ...(session && { guests: false }),
        // Without the parameter the server returns both.
        ...(!deactivated && { deactivated: false }),
        ...(from !== null && { from }),
      });
    }).pipe(
      map((page) => ({
        items: page.users.map(toSummary),
        next: nextPage(page),
      })),
    );
  }

  user(accountId: string, userId: string): Observable<AdminUser> {
    return this.requests
      .get<RawUser>(accountId, userPath(userId))
      .pipe(map(toUser));
  }

  /** Newest first. */
  devices(
    accountId: string,
    userId: string,
  ): Observable<readonly AdminDevice[]> {
    return this.requests
      .get<{ readonly devices: readonly RawDevice[] }>(
        accountId,
        `${userPath(userId)}/devices`,
      )
      .pipe(
        map(({ devices }) =>
          devices
            .map(toDevice)
            .sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0)),
        ),
      );
  }

  /** The IDs of the rooms a user is in, all at once: the server has no pages for this. */
  joinedRooms(
    accountId: string,
    userId: string,
  ): Observable<readonly string[]> {
    return this.requests
      .get<{ readonly joined_rooms?: readonly string[] | null }>(
        accountId,
        `/v1/users/${encodeURIComponent(userId)}/joined_rooms`,
      )
      .pipe(
        map(({ joined_rooms }) => {
          if (!Array.isArray(joined_rooms)) {
            throw new ServerAdminError('unsupported');
          }
          return joined_rooms;
        }),
      );
  }

  /**
   * Asks whether the name is free, then creates the account once. The request would change the
   * account and password of a name in use. Fails with a {@link ChangeNotSentError} when that
   * question had no answer.
   */
  create(accountId: string, account: NewAccount): Observable<NewAccountAnswer> {
    const { username, displayName, password } = account;
    const userId = `@${username}:${splitUserId(accountId).server}`;
    return this.oneAtATime(userId, { kind: 'under-way' }, () =>
      this.askName(accountId, username).pipe(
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
      ),
    );
  }

  /**
   * Reads the user first: the same request would change the password of an active account, and
   * then nothing is sent. Fails with a {@link ChangeNotSentError} when they could not be read.
   */
  reactivate(
    accountId: string,
    userId: string,
    newPassword: string,
  ): Observable<ReactivationAnswer> {
    const path = userPath(userId);
    return changeOther(accountId, userId, () =>
      this.oneAtATime(userId, 'under-way', () =>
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
      ),
    );
  }

  /** A suspended user can read messages but not send any. */
  setSuspended(
    accountId: string,
    userId: string,
    suspended: boolean,
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'PUT',
        `/v1/suspend/${encodeURIComponent(userId)}`,
        { suspend: suspended },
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
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `/v1/reset_password/${encodeURIComponent(userId)}`,
        {
          new_password: change.newPassword,
          logout_devices: change.signOutDevices,
        },
      ),
    );
  }

  signOutDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `${userPath(userId)}/delete_devices`,
        { devices: deviceIds },
      ),
    );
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

  /**
   * Answers `underWay` and sends nothing while another request for the same account runs: both
   * set its password, so the later one would win unseen. Unsubscribing doesn't stop a request
   * already sent but lets the next one through, so callers wait for the end.
   */
  private oneAtATime<T>(
    userId: string,
    underWay: T,
    request: () => Observable<T>,
  ): Observable<T> {
    return defer(() => {
      const id = userId.toLowerCase();
      if (this.underWay.has(id)) return of(underWay);
      this.underWay.add(id);
      return request().pipe(finalize(() => this.underWay.delete(id)));
    });
  }

  private askName(accountId: string, username: string): Observable<NameAnswer> {
    return this.requests
      .get<{ readonly available?: unknown }>(
        accountId,
        '/v1/username_available',
        { username },
      )
      .pipe(
        map(({ available }): NameAnswer => {
          if (available === true) return 'free';
          if (available === false) return 'taken';
          throw new ServerAdminError('unsupported');
        }),
        catchError((error: unknown) => {
          const refusal = nameRefusal(error);
          return refusal ? of(refusal) : notSent(error);
        }),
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

/**
 * The server compares names and the part of an ID between `@` and `:`, never a whole ID. An ID of
 * another server stays whole, to match nobody rather than the local user of the same name.
 */
function searchedName(search: string, accountId: string): string {
  if (!search.startsWith('@')) return search;
  const [typed, own] = [splitUserId(search), splitUserId(accountId)];
  return own.server.toLowerCase().startsWith(typed.server.toLowerCase())
    ? typed.localpart
    : search;
}

/** Also of an ID typed in part. A server name may hold a `:` of its own, before a port. */
function splitUserId(userId: string): { localpart: string; server: string } {
  const [localpart, ...server] = userId.slice(1).split(':');
  return { localpart, server: server.join(':') };
}

function notSent(cause: unknown): Observable<never> {
  return throwError(() => new ChangeNotSentError(cause));
}

/**
 * What a failed question about a name says about the name, or null when it says nothing: a 401,
 * 403 or 429 is about the admin's request.
 */
function nameRefusal(error: unknown): 'taken' | 'refused' | null {
  if (!(error instanceof MatrixError) || !error.errcode) return null;
  if (isNameInUse(error)) return 'taken';
  const status = error.httpStatus ?? 0;
  const isAboutName =
    status >= 400 && status < 500 && ![401, 403, 429].includes(status);
  return isAboutName ? 'refused' : null;
}

function isNameInUse(error: unknown): boolean {
  return error instanceof MatrixError && error.errcode === 'M_USER_IN_USE';
}

function userPath(userId: string): string {
  return `/v2/users/${encodeURIComponent(userId)}`;
}

function toSummary(raw: RawUser): AdminUserSummary {
  return {
    userId: raw.name,
    displayName: visibleName(raw.displayname),
    avatarMxc: raw.avatar_url || null,
    admin: !!raw.admin,
    locked: !!raw.locked,
    deactivated: !!raw.deactivated,
  };
}

function toDevice(raw: RawDevice): AdminDevice {
  return {
    deviceId: raw.device_id,
    name: visibleName(raw.display_name),
    lastSeenAt: raw.last_seen_ts ?? null,
  };
}

function toUser(raw: RawUser): AdminUser {
  return {
    ...toSummary(raw),
    suspended: raw.suspended ?? null,
    // Some servers send 0 for a time they never stored.
    createdAt: raw.creation_ts ? raw.creation_ts * 1000 : null,
    bridgeId: raw.appservice_id || null,
  };
}
