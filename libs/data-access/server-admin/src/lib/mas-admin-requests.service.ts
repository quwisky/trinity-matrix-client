import { Injectable, inject, untracked } from '@angular/core';
import { HTTPError, MatrixError, Method } from 'matrix-js-sdk';
import type { QueryDict } from 'matrix-js-sdk/lib/utils';
import { Observable, catchError, defer, throwError } from 'rxjs';
import { reportMatrixRequestFailure } from '@trinity/util/matrix';
import { timeLimitOf } from './admin-request';
import { authorizedRequest, type AdminSession } from './admin-session-client';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

export const MAS_ADMIN_PREFIX = '/api/admin/v1';

/**
 * Requests to the admin interface of the sign-in service (MAS) of an account's server. Paths are
 * encoded by the caller. Cold.
 */
@Injectable({ providedIn: 'root' })
export class MasAdminRequests {
  private readonly sessions = inject(ServerAdminSessionsService);

  /** `path` is below `api/admin/v1`. Fails with `not-signed-in` without an admin access. */
  get<T>(accountId: string, path: string, query?: QueryDict): Observable<T> {
    return this.request(accountId, (session) =>
      send<T>(session, Method.Get, `${MAS_ADMIN_PREFIX}${path}`, query),
    );
  }

  post<T = unknown>(
    accountId: string,
    path: string,
    body?: object,
  ): Observable<T> {
    return this.request(accountId, (session) =>
      send<T>(
        session,
        Method.Post,
        `${MAS_ADMIN_PREFIX}${path}`,
        undefined,
        body,
      ),
    );
  }

  /** The OpenAPI document in which the service lists what its version can do. */
  apiDescription(accountId: string): Observable<unknown> {
    return this.request(accountId, (session) =>
      send(session, Method.Get, '/api/spec.json'),
    );
  }

  private request<T>(
    accountId: string,
    sendWith: (session: AdminSession) => Observable<T>,
  ): Observable<T> {
    return defer(() => {
      // Untracked: an effect that sends a request must not send it again when an access ends.
      const session = untracked(() => this.sessions.sessionOf(accountId));
      return session
        ? sendWith(session)
        : throwError(() => new ServerAdminError('not-signed-in'));
    });
  }
}

function send<T>(
  session: AdminSession,
  method: Method,
  path: string,
  query?: QueryDict,
  body?: object,
): Observable<T> {
  return authorizedRequest(session, method, async () => {
    const answer = await session.client.http.authedRequest<Blob>(
      method,
      path,
      query,
      body,
      {
        baseUrl: session.signInServiceUrl,
        prefix: '',
        localTimeoutMs: timeLimitOf(method),
        // Parsed by the SDK, the empty answer to some changes would read as a failure.
        rawResponseBody: true,
        headers: { Accept: 'application/json' },
      },
    );
    const text = await answer.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }).pipe(
    catchError((error: unknown) => throwError(() => typedFailure(error))),
  );
}

/** Its admin interface is off, or something else answers there. */
export class NoMasInterfaceError extends ServerAdminError {
  constructor() {
    super('unsupported');
  }
}

/** Logs why something went without the service. An interface that is off is no failure. */
export function reportMasFailure(operation: string, error: unknown): void {
  if (!(error instanceof NoMasInterfaceError)) {
    reportMatrixRequestFailure(operation, error);
  }
}

/** Whether the service itself said that it couldn't do what it was asked, with a 500 too. */
export function isMasError(error: unknown): boolean {
  return error instanceof ServerAdminError
    ? ['not-found', 'conflict', 'weak-password', 'refused'].includes(
        error.failure,
      )
    : error instanceof HTTPError && titlesIn(error) !== null;
}

/** An answer that isn't the service's own, such as a proxy's, doesn't say what was done. */
function typedFailure(error: unknown): unknown {
  if (!(error instanceof HTTPError)) return error;
  const status = error.httpStatus ?? 0;
  const titles = titlesIn(error);
  if (!titles) {
    return status === 404 ? new NoMasInterfaceError() : error;
  }
  if (status < 400 || status >= 500) return error;
  if (status === 401) return new ServerAdminError('not-accepted');
  if (status === 404) return new ServerAdminError('not-found');
  if (status === 409) return new ServerAdminError('conflict');
  return status === 400 && titles.includes('Password is too weak')
    ? new ServerAdminError('weak-password')
    : new ServerAdminError('refused', status);
}

/** Null unless the service itself answered: `{ "errors": [{ "title": "…" }] }`. */
function titlesIn(error: HTTPError): readonly unknown[] | null {
  const errors: unknown =
    error instanceof MatrixError ? error.data['errors'] : undefined;
  return Array.isArray(errors)
    ? errors.map((item: { readonly title?: unknown } | null) => item?.title)
    : null;
}
