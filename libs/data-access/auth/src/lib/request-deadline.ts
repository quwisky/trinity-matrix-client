import { MATRIX_REQUEST_TIMEOUT_MS } from '@trinity/data-access/matrix-client';
import { type MonoTypeOperatorFunction, throwError, timeout } from 'rxjs';
import { SignInTimedOutError } from './account-errors';

/** Ends the wait for a server that accepted a request and never answers it. */
export function requestDeadline<T>(): MonoTypeOperatorFunction<T> {
  return timeout({ first: MATRIX_REQUEST_TIMEOUT_MS });
}

/**
 * {@link requestDeadline} for a step that signs in. Giving up stops the waiting, not the server,
 * so its error says that the sign-in may have gone through.
 */
export function signInDeadline<T>(): MonoTypeOperatorFunction<T> {
  return timeout({
    first: MATRIX_REQUEST_TIMEOUT_MS,
    with: () => throwError(() => new SignInTimedOutError()),
  });
}
