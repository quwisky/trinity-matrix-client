import { Injectable, inject } from '@angular/core';
import {
  Observable,
  catchError,
  concatMap,
  filter,
  from,
  map,
  mergeMap,
  of,
  reduce,
  timeout,
} from 'rxjs';
import {
  MasAdminRequests,
  reportMasFailure,
} from './mas-admin-requests.service';
import { allResources, unsupported } from './mas-resources';
import { MasUsers } from './mas-users';
import { ServerAdminError } from './server-admin-error';

/**
 * `failed`: some may still be active, or it couldn't be found out which there are.
 * `unknown-account`: the service has no such account, so no session of it either.
 */
export type SessionsAnswer = 'ended' | 'failed' | 'unknown-account';

interface SessionList {
  readonly path: string;
  /** Names the user in the filter of the list, and with `_id` in each session. */
  readonly whose: 'user' | 'actor_user';
  readonly endWith: 'finish' | 'revoke';
}

const BROWSER_SESSIONS: SessionList = {
  path: '/user-sessions',
  whose: 'user',
  endWith: 'finish',
};
const APP_SESSIONS: readonly SessionList[] = [
  { path: '/compat-sessions', whose: 'user', endWith: 'finish' },
  { path: '/oauth2-sessions', whose: 'user', endWith: 'finish' },
  // Tokens that an admin made. The person they act as needn't be the one who owns them.
  { path: '/personal-sessions', whose: 'actor_user', endWith: 'revoke' },
];
/** What names the device in a scope, stable and unstable. */
const DEVICE_SCOPES = [
  'urn:matrix:client:device:',
  'urn:matrix:org.matrix.msc2967.client:device:',
];
const ENDED_AT_ONCE = 5;
const TIMEOUT_MS = 20_000;

interface MasSession {
  readonly id: string;
  /** Not checked yet. */
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** `in-part`: it is on another device too, so it can't be ended. */
type Chosen = 'yes' | 'no' | 'in-part';

/**
 * Ends the sessions a user has at the sign-in service (MAS). The devices of active ones come back
 * on the homeserver whenever the service tells it which devices the user has, as after a lock.
 * So end them before the homeserver deletes the devices. Cold; never fails; sends nothing twice.
 */
@Injectable({ providedIn: 'root' })
export class MasUserSessions {
  private readonly requests = inject(MasAdminRequests);
  private readonly masUsers = inject(MasUsers);

  /** Those of browsers that are signed in at the service too. `masId` is the service's own. */
  endAll(
    accountId: string,
    masId: string,
  ): Observable<Exclude<SessionsAnswer, 'unknown-account'>> {
    // Those of browsers first: such a browser could sign another app in meanwhile.
    return this.end(accountId, masId, [BROWSER_SESSIONS, ...APP_SESSIONS]).pipe(
      map(() => 'ended' as const),
      timeout({ first: TIMEOUT_MS }),
      catchError(reportedAsFailed),
    );
  }

  /**
   * Only those of the apps on these devices; none that names no device. One that names another
   * device too is left, which counts as failed.
   */
  endDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<SessionsAnswer> {
    const howChosen = (session: MasSession): Chosen => {
      const named = devicesOf(session);
      if (!named.some((id) => deviceIds.includes(id))) return 'no';
      return named.every((id) => deviceIds.includes(id)) ? 'yes' : 'in-part';
    };
    return this.masUsers.find(accountId, userId).pipe(
      concatMap((user) =>
        user
          ? this.end(accountId, user.id, APP_SESSIONS, howChosen).pipe(
              map(() => 'ended' as const),
            )
          : of('unknown-account' as const),
      ),
      timeout({ first: TIMEOUT_MS }),
      catchError(reportedAsFailed),
    );
  }

  /** Fails with the first failure, but not before it has tried to end all the others. */
  private end(
    accountId: string,
    masId: string,
    lists: readonly SessionList[],
    howChosen: (session: MasSession) => Chosen = () => 'yes',
  ): Observable<void> {
    return from(lists).pipe(
      concatMap((list) =>
        allResources(this.requests, accountId, list.path, {
          [`filter[${list.whose}]`]: masId,
          'filter[status]': 'active',
        }).pipe(
          // All are checked before the first is ended.
          mergeMap((resources) =>
            resources
              .map((resource) => toSession(resource, list, masId))
              .map((session) => ({
                id: session.id,
                chosen: howChosen(session),
              })),
          ),
          filter(({ chosen }) => chosen !== 'no'),
          mergeMap(
            ({ id, chosen }) =>
              chosen === 'in-part'
                ? of({ error: unsupported() })
                : this.finish(
                    accountId,
                    `${list.path}/${encodeURIComponent(id)}/${list.endWith}`,
                  ),
            ENDED_AT_ONCE,
          ),
          catchError((error: unknown) => of({ error })),
        ),
      ),
      reduce<{ error: unknown } | null, { error: unknown } | null>(
        (first, failure) => first ?? failure,
        null,
      ),
      map((failure) => {
        if (failure) throw failure.error;
      }),
    );
  }

  /** Null when it is over. */
  private finish(
    accountId: string,
    path: string,
  ): Observable<{ readonly error: unknown } | null> {
    return this.requests.post(accountId, path).pipe(
      map(() => null),
      catchError((error: unknown) => of(isOver(error) ? null : { error })),
    );
  }
}

function reportedAsFailed(error: unknown): Observable<'failed'> {
  reportMasFailure("end a user's sessions", error);
  return of('failed');
}

/**
 * The service answers 400 for a session that has ended before, 409 for such a personal one, and
 * 404 for one it forgot.
 */
function isOver(error: unknown): boolean {
  return (
    error instanceof ServerAdminError &&
    (error.failure === 'not-found' ||
      error.failure === 'conflict' ||
      (error.failure === 'refused' && error.httpStatus === 400))
  );
}

/** The service ignores a filter it doesn't know, and would then answer with everybody's sessions. */
function toSession(
  resource: unknown,
  { whose }: SessionList,
  masId: string,
): MasSession {
  const { id, attributes } = (resource ?? {}) as Partial<MasSession>;
  if (typeof id !== 'string' || attributes?.[`${whose}_id`] !== masId) {
    throw unsupported();
  }
  return { id, attributes };
}

function devicesOf({
  attributes: { device_id, scope },
}: MasSession): readonly string[] {
  if (typeof scope === 'string') {
    return scope
      .split(' ')
      .flatMap((part) =>
        DEVICE_SCOPES.filter((prefix) => part.startsWith(prefix)).map(
          (prefix) => part.slice(prefix.length),
        ),
      );
  }
  if (typeof device_id === 'string') return [device_id];
  if (device_id === null) return [];
  throw unsupported();
}
