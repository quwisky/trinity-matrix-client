import { Injectable, inject } from '@angular/core';
import {
  Observable,
  catchError,
  concatMap,
  defer,
  from,
  map,
  mergeMap,
  of,
  reduce,
  timeout,
} from 'rxjs';
import {
  MasAdminRequests,
  NoMasInterfaceError,
  reportMasFailure,
} from './mas-admin-requests.service';
import { allResources, firstResources, unsupported } from './mas-resources';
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
  /** An older service has no such list, and so no such session. */
  readonly mayBeMissing?: true;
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
  {
    path: '/personal-sessions',
    whose: 'actor_user',
    endWith: 'revoke',
    mayBeMissing: true,
  },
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

interface Failure {
  readonly error: unknown;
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
    return this.inTurn([BROWSER_SESSIONS, ...APP_SESSIONS], (list) =>
      this.endWhole(accountId, masId, list),
    ).pipe(timeout({ first: TIMEOUT_MS }), catchError(reportedAsFailed));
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
    return this.masUsers.find(accountId, userId).pipe(
      concatMap((user) =>
        user
          ? this.inTurn(APP_SESSIONS, (list) =>
              this.endOnDevices(accountId, user.id, list, deviceIds),
            )
          : of('unknown-account' as const),
      ),
      timeout({ first: TIMEOUT_MS }),
      catchError(reportedAsFailed),
    );
  }

  /** Fails with the first failure, but not before it has tried all the lists. */
  private inTurn(
    lists: readonly SessionList[],
    end: (list: SessionList) => Observable<Failure | null>,
  ): Observable<'ended'> {
    return from(lists).pipe(
      concatMap((list) =>
        end(list).pipe(
          catchError((error: unknown) =>
            of(
              list.mayBeMissing && error instanceof NoMasInterfaceError
                ? null
                : { error },
            ),
          ),
        ),
      ),
      reduce(firstFailure, null),
      map((failure) => {
        if (failure) throw failure.error;
        return 'ended';
      }),
    );
  }

  /**
   * Reads the first page again and again until it has nothing new: the service's next page of a
   * person's browser sessions starts at the wrong place. Sends nothing twice for one still there.
   */
  private endWhole(
    accountId: string,
    masId: string,
    list: SessionList,
  ): Observable<Failure | null> {
    const seen = new Set<string>();
    const endPage = (): Observable<Failure | null> =>
      firstResources(
        this.requests,
        accountId,
        list.path,
        activeOf(list, masId),
      ).pipe(
        concatMap(({ resources, isLast }) => {
          const ids = resources.map(
            (resource) => toSession(resource, list, masId).id,
          );
          const untried = ids.filter((id) => !seen.has(id));
          const stillThere =
            untried.length < ids.length ? { error: unsupported() } : null;
          if (!untried.length) return of(stillThere);
          untried.forEach((id) => seen.add(id));
          return this.finishAll(accountId, list, untried).pipe(
            map((failure) => failure ?? stillThere),
            concatMap((failure) =>
              isLast
                ? of(failure)
                : endPage().pipe(map((later) => failure ?? later)),
            ),
          );
        }),
      );
    return defer(endPage);
  }

  private endOnDevices(
    accountId: string,
    masId: string,
    list: SessionList,
    deviceIds: readonly string[],
  ): Observable<Failure | null> {
    return allResources(
      this.requests,
      accountId,
      list.path,
      activeOf(list, masId),
    ).pipe(
      concatMap((resources) => {
        const sessions = resources
          .map((resource) => toSession(resource, list, masId))
          .map((session) => ({ id: session.id, devices: devicesOf(session) }))
          .filter(({ devices }) =>
            devices.some((id) => deviceIds.includes(id)),
          );
        const onlyThere = sessions.filter(({ devices }) =>
          devices.every((id) => deviceIds.includes(id)),
        );
        const isAnyElsewhere = onlyThere.length < sessions.length;
        return this.finishAll(
          accountId,
          list,
          onlyThere.map(({ id }) => id),
        ).pipe(
          map(
            (failure) =>
              failure ?? (isAnyElsewhere ? { error: unsupported() } : null),
          ),
        );
      }),
    );
  }

  /** Answers with the first failure, once it has tried them all. */
  private finishAll(
    accountId: string,
    { path, endWith }: SessionList,
    ids: readonly string[],
  ): Observable<Failure | null> {
    return from(ids).pipe(
      mergeMap(
        (id) =>
          this.finish(
            accountId,
            `${path}/${encodeURIComponent(id)}/${endWith}`,
          ),
        ENDED_AT_ONCE,
      ),
      reduce(firstFailure, null),
    );
  }

  /** Null when it is over. */
  private finish(accountId: string, path: string): Observable<Failure | null> {
    return this.requests.post(accountId, path).pipe(
      map(() => null),
      catchError((error: unknown) => of(isOver(error) ? null : { error })),
    );
  }
}

function firstFailure(
  first: Failure | null,
  failure: Failure | null,
): Failure | null {
  return first ?? failure;
}

function activeOf(
  { whose }: SessionList,
  masId: string,
): Readonly<Record<string, string>> {
  return { [`filter[${whose}]`]: masId, 'filter[status]': 'active' };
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
