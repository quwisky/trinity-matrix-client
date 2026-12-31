import { Injectable, inject } from '@angular/core';
import {
  EMPTY,
  Observable,
  catchError,
  expand,
  map,
  mergeMap,
  of,
  throwError,
  toArray,
} from 'rxjs';
import { MasAdminRequests } from './mas-admin-requests.service';
import { ServerAdminError } from './server-admin-error';
import { splitUserId } from './user-id';

export interface MasUser {
  /** The sign-in service's own. */
  readonly id: string;
  readonly admin: boolean;
  readonly locked: boolean;
  readonly deactivated: boolean;
}

interface NamedMasUser {
  readonly username: string;
  readonly user: MasUser;
}

interface RawAnswer {
  readonly data?: unknown;
  readonly links?: { readonly next?: unknown } | null;
}

interface AdminsPage {
  readonly usernames: readonly string[];
  /** The place in the list where the next page starts; null on the last page. */
  readonly next: string | null;
}

const PAGE_AFTER = 'page[after]';

/** The accounts a server's sign-in service (MAS) knows. Cold. */
@Injectable({ providedIn: 'root' })
export class MasUsers {
  private readonly requests = inject(MasAdminRequests);

  /** Null when MAS doesn't know the account. */
  find(accountId: string, userId: string): Observable<MasUser | null> {
    const { localpart, server } = splitUserId(userId);
    if (server !== splitUserId(accountId).server) return of(null);
    return this.requests
      .get<RawAnswer | null>(
        accountId,
        `/users/by-username/${encodeURIComponent(localpart)}`,
      )
      .pipe(
        map((answer) => {
          const { username, user } = toUser(answer?.data);
          return username === localpart ? user : null;
        }),
        catchError((error: unknown) =>
          error instanceof ServerAdminError && error.failure === 'not-found'
            ? of(null)
            : throwError(() => error),
        ),
      );
  }

  /** The usernames of all admins. */
  admins(accountId: string): Observable<ReadonlySet<string>> {
    return this.adminsPage(accountId, null).pipe(
      expand(({ next }) =>
        next === null ? EMPTY : this.adminsPage(accountId, next),
      ),
      mergeMap(({ usernames }) => usernames),
      toArray(),
      map((usernames) => new Set(usernames)),
    );
  }

  private adminsPage(
    accountId: string,
    after: string | null,
  ): Observable<AdminsPage> {
    return this.requests
      .get<RawAnswer | null>(accountId, '/users', {
        'filter[admin]': true,
        'page[first]': 100,
        ...(after !== null && { [PAGE_AFTER]: after }),
      })
      .pipe(
        map((answer) => {
          if (!Array.isArray(answer?.data)) throw unsupported();
          const next = nextPlace(answer.links?.next);
          // Following it would never end.
          if (next !== null && next === after) throw unsupported();
          return {
            usernames: answer.data.map((user) => toUser(user).username),
            next,
          };
        }),
      );
  }
}

function toUser(resource: unknown): NamedMasUser {
  const { id, attributes } = (resource ?? {}) as Record<string, unknown>;
  const { username, admin, locked_at, deactivated_at } = (attributes ??
    {}) as Record<string, unknown>;
  if (
    typeof id !== 'string' ||
    typeof username !== 'string' ||
    typeof admin !== 'boolean'
  ) {
    throw unsupported();
  }
  return {
    username,
    user: {
      id,
      admin,
      locked: hasHappened(locked_at),
      deactivated: hasHappened(deactivated_at),
    },
  };
}

function hasHappened(time: unknown): boolean {
  if (time != null && typeof time !== 'string') throw unsupported();
  return time != null;
}

/** Only the place is taken from the address, so the token goes nowhere the server names. */
function nextPlace(next: unknown): string | null {
  if (next == null) return null;
  const place = new URLSearchParams(String(next).split('?')[1]).get(PAGE_AFTER);
  if (!place) throw unsupported();
  return place;
}

function unsupported(): ServerAdminError {
  return new ServerAdminError('unsupported');
}
