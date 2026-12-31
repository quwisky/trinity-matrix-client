import { Observable, throwError } from 'rxjs';
import { ChangeNotSentError } from './server-admin-error';

/** For a request that a change needs first. */
export function notSent(cause: unknown): Observable<never> {
  return throwError(() => new ChangeNotSentError(cause));
}
