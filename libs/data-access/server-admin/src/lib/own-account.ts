import { Observable, throwError } from 'rxjs';
import { ServerAdminError } from './server-admin-error';

/** No admin changes their own account here. */
export function changeOther<T>(
  accountId: string,
  userId: string,
  request: () => Observable<T>,
): Observable<T> {
  return userId === accountId
    ? throwError(() => new ServerAdminError('own-account'))
    : request();
}
