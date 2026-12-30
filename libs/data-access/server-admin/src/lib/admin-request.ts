import {
  HTTPError,
  MatrixError,
  Method,
  type IRequestOpts,
  type MatrixClient,
} from 'matrix-js-sdk';
import type { QueryDict } from 'matrix-js-sdk/lib/utils';
import { Observable, catchError, defer, throwError } from 'rxjs';
import { ServerAdminError } from './server-admin-error';

const ADMIN_PREFIX = '/_synapse/admin';
export const READ_TIMEOUT_MS = 30_000;
/** The longest delay a timer takes; a longer one, `Infinity` included, fires at once. */
const NO_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * One request to the homeserver's admin interface. Cold. GETs time out after 30 s. Writes have
 * no limit: a slow deactivation must not read as failed. The limit is always passed, because
 * the client applies its own to a request without one.
 */
export function adminRequest<T>(
  client: MatrixClient,
  method: Method,
  path: string,
  query?: QueryDict,
  body?: object,
  options?: Pick<IRequestOpts, 'rawResponseBody' | 'headers'>,
): Observable<T> {
  return defer(() =>
    client.http.authedRequest<T>(method, path, query, body, {
      prefix: ADMIN_PREFIX,
      localTimeoutMs: method === Method.Get ? READ_TIMEOUT_MS : NO_TIMEOUT_MS,
      ...options,
    }),
  ).pipe(catchError((error: unknown) => throwError(() => typedFailure(error))));
}

function typedFailure(error: unknown): unknown {
  const errcode = error instanceof MatrixError ? error.errcode : undefined;
  const status = error instanceof HTTPError ? error.httpStatus : undefined;
  if (status === 404 && errcode === 'M_NOT_FOUND') {
    return new ServerAdminError('not-found');
  }
  if (errcode === 'M_UNRECOGNIZED' || status === 404 || status === 405) {
    return new ServerAdminError('unsupported');
  }
  return error;
}
