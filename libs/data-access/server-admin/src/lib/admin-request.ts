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
 * GETs time out after 30 s. Writes have no limit: a slow deactivation must not read as failed.
 * Always pass it, because the client applies its own limit to a request without one.
 */
export function timeLimitOf(method: Method): number {
  return method === Method.Get ? READ_TIMEOUT_MS : NO_TIMEOUT_MS;
}

export type AdminRequestOptions = Pick<
  IRequestOpts,
  'rawResponseBody' | 'headers' | 'localTimeoutMs'
>;

/** One request to the homeserver's admin interface. Cold. */
export function adminRequest<T>(
  client: MatrixClient,
  method: Method,
  path: string,
  query?: QueryDict,
  body?: object,
  options?: AdminRequestOptions,
): Observable<T> {
  return defer(() =>
    client.http.authedRequest<T>(method, path, query, body, {
      prefix: ADMIN_PREFIX,
      localTimeoutMs: timeLimitOf(method),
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
