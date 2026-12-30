import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { HTTPError, Method } from 'matrix-js-sdk';
import type { QueryDict } from 'matrix-js-sdk/lib/utils';
import {
  Observable,
  catchError,
  concat,
  defer,
  ignoreElements,
  throwError,
} from 'rxjs';
import { adminRequest } from './admin-request';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ServerAdminError } from './server-admin-error';

const WRITE_METHODS = {
  PUT: Method.Put,
  POST: Method.Post,
  DELETE: Method.Delete,
} as const;

/** Admin requests for one account. Paths are encoded by the caller. Cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminRequests {
  private readonly matrix = inject(MatrixClientService);
  private readonly access = inject(ServerAdminAccessService);

  get<T>(accountId: string, path: string, query?: QueryDict): Observable<T> {
    return this.request(accountId, Method.Get, path, query);
  }

  send<T = unknown>(
    accountId: string,
    method: keyof typeof WRITE_METHODS,
    path: string,
    body?: object,
  ): Observable<T> {
    return this.request(
      accountId,
      WRITE_METHODS[method],
      path,
      undefined,
      body,
    );
  }

  private request<T>(
    accountId: string,
    method: Method,
    path: string,
    query?: QueryDict,
    body?: object,
  ): Observable<T> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      return client
        ? adminRequest<T>(client, method, path, query, body)
        : throwError(() => new ServerAdminError('not-signed-in'));
    }).pipe(
      catchError((error: unknown) => {
        const failure = throwError(() => error);
        // The account may have lost its admin rights.
        return error instanceof HTTPError && error.httpStatus === 403
          ? concat(
              this.access.refresh(accountId).pipe(ignoreElements()),
              failure,
            )
          : failure;
      }),
    );
  }
}
