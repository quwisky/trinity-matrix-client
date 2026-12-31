import { Injectable, inject } from '@angular/core';
import { Observable, catchError, map, of, throwError } from 'rxjs';
import { MasAdminRequests } from './mas-admin-requests.service';
import {
  UnreadableAnswerError,
  allResources,
  unsupported,
  type RawAnswer,
} from './mas-resources';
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
    return allResources(this.requests, accountId, '/users', {
      'filter[admin]': true,
    }).pipe(
      map((users) => new Set(users.map((user) => toUser(user).username))),
      catchError((error: unknown) =>
        throwError(() =>
          error instanceof UnreadableAnswerError ? unsupported() : error,
        ),
      ),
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
