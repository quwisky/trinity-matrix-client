import { HTTPError } from 'matrix-js-sdk';
import {
  EMPTY,
  Observable,
  catchError,
  exhaustMap,
  filter,
  interval,
  of,
  startWith,
  take,
  throwError,
} from 'rxjs';
import { ServerAdminError } from './server-admin-error';

/** The server no longer knows this job. */
export type JobEnd = { readonly kind: 'unknown' };

type Running = { readonly kind: 'running' };

const POLL_MS = 2000;

/**
 * `running` at once, then how the job ended. `ask` answers `running` until then. Unsubscribing
 * stops the asking, not the job.
 */
export function followJob<T extends { readonly kind: string }>(
  ask: () => Observable<T>,
): Observable<T | Running | JobEnd> {
  return interval(POLL_MS).pipe(
    // A slow answer must not be overtaken by the next question.
    exhaustMap(() => ended(ask)),
    take(1),
    startWith<T | Running | JobEnd>({ kind: 'running' }),
  );
}

/** One question about a job; answers only once it has ended. */
function ended<T extends { readonly kind: string }>(
  ask: () => Observable<T>,
): Observable<T | JobEnd> {
  return ask().pipe(
    filter(({ kind }) => kind !== 'running'),
    catchError((error: unknown) => {
      if (
        error instanceof ServerAdminError &&
        error.failure !== 'not-signed-in'
      ) {
        return of<JobEnd>({ kind: 'unknown' });
      }
      // Anything passing is asked again at the next turn.
      return isFinal(error) ? throwError(() => error) : EMPTY;
    }),
  );
}

/** Whether asking again cannot help. */
function isFinal(error: unknown): boolean {
  if (error instanceof ServerAdminError) return true;
  const status = error instanceof HTTPError ? error.httpStatus : undefined;
  return (
    status !== undefined && status < 500 && status !== 408 && status !== 429
  );
}
