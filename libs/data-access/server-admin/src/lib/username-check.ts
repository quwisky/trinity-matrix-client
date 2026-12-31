import { Injectable, inject } from '@angular/core';
import { MatrixError } from 'matrix-js-sdk';
import { Observable, catchError, map, of } from 'rxjs';
import { notSent } from './not-sent';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';

type NameAnswer = 'free' | 'taken' | 'refused';

/** Asks the homeserver whether a new account can have a username. */
@Injectable({ providedIn: 'root' })
export class UsernameCheck {
  private readonly requests = inject(ServerAdminRequests);

  /** Cold. Fails with a {@link ChangeNotSentError} without an answer about the name. */
  ask(accountId: string, username: string): Observable<NameAnswer> {
    return this.requests
      .get<{ readonly available?: unknown }>(
        accountId,
        '/v1/username_available',
        { username },
      )
      .pipe(
        map(({ available }): NameAnswer => {
          if (available === true) return 'free';
          if (available === false) return 'taken';
          throw new ServerAdminError('unsupported');
        }),
        catchError((error: unknown) => {
          const refusal = nameRefusal(error);
          return refusal ? of(refusal) : notSent(error);
        }),
      );
  }
}

/**
 * What a failed question about a name says about the name, or null when it says nothing: a 401,
 * 403 or 429 is about the admin's request.
 */
function nameRefusal(error: unknown): 'taken' | 'refused' | null {
  if (!(error instanceof MatrixError) || !error.errcode) return null;
  if (isNameInUse(error)) return 'taken';
  const status = error.httpStatus ?? 0;
  const isAboutName =
    status >= 400 && status < 500 && ![401, 403, 429].includes(status);
  return isAboutName ? 'refused' : null;
}

export function isNameInUse(error: unknown): boolean {
  return error instanceof MatrixError && error.errcode === 'M_USER_IN_USE';
}
