import { Injectable, inject, untracked } from '@angular/core';
import {
  Observable,
  catchError,
  defer,
  map,
  of,
  switchMap,
  throwError,
  timeout,
} from 'rxjs';
import { MasAdminRequests } from './mas-admin-requests.service';
import {
  UnreadableAnswerError,
  allResources,
  type RawAnswer,
} from './mas-resources';
import {
  ChangeNotConfirmedError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminOfferService } from './server-admin-offer.service';
import type {
  CodeActions,
  SignUpCode,
  SignUpMode,
} from './sign-up-codes.model';

const CODES_PATH = '/user-registration-tokens';
const DAY_MS = 86_400_000;
/** For all pages together, which are as many as the service says. */
const LIST_TIMEOUT_MS = 60_000;

/** Manages sign-up codes through the server's sign-in service (MAS), which can't delete any. */
@Injectable({ providedIn: 'root' })
export class MasCodes implements CodeActions {
  private readonly requests = inject(MasAdminRequests);
  private readonly offers = inject(ServerAdminOfferService);

  codes(accountId: string): Observable<readonly SignUpCode[]> {
    return allResources(this.requests, accountId, CODES_PATH).pipe(
      timeout({ first: LIST_TIMEOUT_MS }),
      map((resources) => resources.map(toCode)),
    );
  }

  /** Fails with a {@link ChangeNotConfirmedError} when the answer doesn't name the code. */
  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode> {
    const { accounts, days } = limits;
    return defer(() =>
      this.requests.post<RawAnswer | null | undefined>(accountId, CODES_PATH, {
        ...(accounts !== null && { usage_limit: accounts }),
        ...(days !== null && {
          expires_at: new Date(Date.now() + days * DAY_MS).toISOString(),
        }),
      }),
    ).pipe(
      map((answer) => {
        try {
          return toCode(answer?.data);
        } catch {
          throw new ChangeNotConfirmedError();
        }
      }),
    );
  }

  /** The service refuses to revoke a code twice, so a refusal is followed by one look at it. */
  retire(accountId: string, id: string): Observable<void> {
    const path = `${CODES_PATH}/${encodeURIComponent(id)}`;
    return this.requests.post(accountId, `${path}/revoke`).pipe(
      map(() => undefined),
      catchError((error: unknown) => {
        const failure = error instanceof ServerAdminError && error.failure;
        if (failure === 'not-found') return of(undefined);
        if (failure !== 'refused' && failure !== 'conflict') {
          return throwError(() => error);
        }
        return this.isRevoked(accountId, path).pipe(
          switchMap((isRevoked) =>
            isRevoked ? of(undefined) : throwError(() => error),
          ),
        );
      }),
    );
  }

  signUpMode(accountId: string): Observable<SignUpMode | null> {
    return defer(() =>
      of(untracked(() => this.offers.signUpModeOf(accountId))),
    );
  }

  /** Never fails: what can't be read is not known to be revoked. */
  private isRevoked(accountId: string, path: string): Observable<boolean> {
    return this.requests.get<RawAnswer | null>(accountId, path).pipe(
      map((answer) => toCode(answer?.data).revoked),
      catchError(() => of(false)),
    );
  }
}

function toCode(resource: unknown): SignUpCode {
  const { id, attributes } = (resource ?? {}) as Record<string, unknown>;
  const { token, usage_limit, times_used, expires_at, revoked_at } =
    (attributes ?? {}) as Record<string, unknown>;
  if (
    typeof id !== 'string' ||
    typeof token !== 'string' ||
    typeof times_used !== 'number' ||
    (usage_limit != null && typeof usage_limit !== 'number') ||
    (revoked_at != null && typeof revoked_at !== 'string')
  ) {
    throw new UnreadableAnswerError();
  }
  return {
    id,
    code: token,
    accountsAllowed: usage_limit ?? null,
    accountsCreated: times_used,
    endsAt: toTime(expires_at),
    revoked: revoked_at != null,
  };
}

function toTime(iso: unknown): number | null {
  if (iso == null) return null;
  const time = Date.parse(String(iso));
  if (Number.isNaN(time)) throw new UnreadableAnswerError();
  return time;
}
