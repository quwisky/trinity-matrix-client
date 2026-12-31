import { Injectable, inject } from '@angular/core';
import {
  Observable,
  catchError,
  concatMap,
  from,
  map,
  mergeMap,
  of,
  reduce,
  timeout,
} from 'rxjs';
import {
  MAS_ADMIN_PREFIX,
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
  /** The filter for whose sessions they are. */
  readonly of: string;
  readonly endWith: string;
}

const COMPAT_SESSIONS: SessionList = {
  path: '/compat-sessions',
  of: 'filter[user]',
  endWith: 'finish',
};
/** Tokens that an admin made. The person they act as needn't be the one who owns them. */
const PERSONAL_SESSIONS: SessionList = {
  path: '/personal-sessions',
  of: 'filter[actor_user]',
  endWith: 'revoke',
};
const APP_SESSIONS: readonly SessionList[] = [
  COMPAT_SESSIONS,
  { ...COMPAT_SESSIONS, path: '/oauth2-sessions' },
  PERSONAL_SESSIONS,
];
const BROWSER_SESSIONS: SessionList = {
  ...COMPAT_SESSIONS,
  path: '/user-sessions',
};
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

  /** Only those of the apps on these devices; none that names no device, or another one. */
  endDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<SessionsAnswer> {
    const isChosen = (session: MasSession) => {
      const named = devicesOf(session);
      return named.length > 0 && named.every((id) => deviceIds.includes(id));
    };
    return this.masUsers.find(accountId, userId).pipe(
      concatMap((user) =>
        user
          ? this.end(accountId, user.id, APP_SESSIONS, isChosen).pipe(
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
    isChosen: (session: MasSession) => boolean = () => true,
  ): Observable<void> {
    return from(lists).pipe(
      concatMap((list) =>
        this.active(accountId, masId, list).pipe(
          mergeMap((resources) => resources.map(toSession).filter(isChosen)),
          mergeMap(
            ({ id }) =>
              this.finish(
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

  private active(
    accountId: string,
    masId: string,
    list: SessionList,
  ): Observable<readonly unknown[]> {
    const sessions$ = allResources(this.requests, accountId, list.path, {
      [list.of]: masId,
      'filter[status]': 'active',
    });
    if (list !== PERSONAL_SESSIONS) return sessions$;
    // MAS has had them since 1.5. A browser can't tell an address that an older one doesn't know
    // from a lost connection, so only the service's own description can say that there are none.
    return sessions$.pipe(
      catchError((error: unknown) =>
        this.requests.apiDescription(accountId).pipe(
          catchError(() => of(null)),
          map((description) => {
            if (isWithoutPersonalSessions(description)) return [];
            throw error;
          }),
        ),
      ),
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

function isWithoutPersonalSessions(description: unknown): boolean {
  const { paths } = (description ?? {}) as { readonly paths?: object | null };
  const has = ({ path }: SessionList) =>
    Object.hasOwn(paths ?? {}, `${MAS_ADMIN_PREFIX}${path}`);
  return has(COMPAT_SESSIONS) && !has(PERSONAL_SESSIONS);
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

function toSession(resource: unknown): MasSession {
  const { id, attributes } = (resource ?? {}) as Partial<MasSession>;
  if (typeof id !== 'string') throw unsupported();
  return { id, attributes: attributes ?? {} };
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
