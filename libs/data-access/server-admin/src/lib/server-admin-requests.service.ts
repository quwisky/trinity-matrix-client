import { Injectable, inject, untracked } from '@angular/core';
import { HTTPError, Method } from 'matrix-js-sdk';
import type { QueryDict } from 'matrix-js-sdk/lib/utils';
import {
  Observable,
  catchError,
  concat,
  defer,
  firstValueFrom,
  ignoreElements,
  throwError,
} from 'rxjs';
import { adminRequest, type AdminRequestOptions } from './admin-request';
import { authorizedRequest } from './admin-session-client';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const WRITE_METHODS = {
  PUT: Method.Put,
  POST: Method.Post,
  DELETE: Method.Delete,
} as const;

/** Admin requests for one account. Paths are encoded by the caller. Cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminRequests {
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly access = inject(ServerAdminAccessService);

  get<T>(accountId: string, path: string, query?: QueryDict): Observable<T> {
    return this.request(accountId, Method.Get, path, query);
  }

  send<T = unknown>(
    accountId: string,
    method: keyof typeof WRITE_METHODS,
    path: string,
    body?: object,
    options?: AdminRequestOptions,
  ): Observable<T> {
    return this.request(
      accountId,
      WRITE_METHODS[method],
      path,
      undefined,
      body,
      options,
    );
  }

  private request<T>(
    accountId: string,
    method: Method,
    path: string,
    query?: QueryDict,
    body?: object,
    options?: AdminRequestOptions,
  ): Observable<T> {
    return defer(() => {
      // Untracked: an effect that sends a request must not send it again when an access ends.
      const { client, session } = untracked(() => ({
        client: this.sessions.clientFor(accountId),
        session: this.sessions.sessionOf(accountId),
      }));
      if (!client) {
        return throwError(() => new ServerAdminError('not-signed-in'));
      }
      const request = adminRequest<T>(
        client,
        method,
        path,
        query,
        body,
        options,
      );
      return (
        session
          ? authorizedRequest(session, method, () => firstValueFrom(request))
          : request
      ).pipe(
        catchError((error: unknown) => {
          const failure = throwError(() => error);
          // The account may have lost its admin rights. An ended access says nothing about now.
          return error instanceof HTTPError &&
            error.httpStatus === 403 &&
            untracked(() => this.sessions.clientFor(accountId)) === client
            ? concat(
                this.access.refresh(accountId).pipe(ignoreElements()),
                failure,
              )
            : failure;
        }),
      );
    });
  }
}
