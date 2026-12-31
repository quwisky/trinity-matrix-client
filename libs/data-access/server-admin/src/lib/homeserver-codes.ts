import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ClientPrefix, MatrixError, Method } from 'matrix-js-sdk';
import { Observable, catchError, defer, from, map, of, throwError } from 'rxjs';
import { READ_TIMEOUT_MS } from './admin-request';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import type {
  CodeActions,
  SignUpCode,
  SignUpMode,
} from './sign-up-codes.model';

interface RawCode {
  readonly token: string;
  readonly uses_allowed?: number | null;
  readonly completed: number;
  readonly expiry_time?: number | null;
}

const CODES_PATH = '/v1/registration_tokens';
const DAY_MS = 86_400_000;
const CODE_STAGES: ReadonlySet<unknown> = new Set([
  'm.login.registration_token',
  'org.matrix.msc3231.login.registration_token',
]);

/** Manages sign-up codes through the homeserver, which keeps them itself. */
@Injectable({ providedIn: 'root' })
export class HomeserverCodes implements CodeActions {
  private readonly requests = inject(ServerAdminRequests);
  private readonly matrix = inject(MatrixClientService);

  /** In the server's order, all at once: it has no pages for these. */
  codes(accountId: string): Observable<readonly SignUpCode[]> {
    return this.requests
      .get<{ readonly registration_tokens?: unknown }>(accountId, CODES_PATH)
      .pipe(
        map(({ registration_tokens }) => {
          if (!Array.isArray(registration_tokens)) {
            throw new ServerAdminError('unsupported');
          }
          return (registration_tokens as RawCode[]).map(toCode);
        }),
      );
  }

  create(
    accountId: string,
    limits: { accounts: number | null; days: number | null },
  ): Observable<SignUpCode> {
    const { accounts, days } = limits;
    return defer(() =>
      this.requests.send<RawCode>(accountId, 'POST', `${CODES_PATH}/new`, {
        ...(accounts !== null && { uses_allowed: accounts }),
        ...(days !== null && { expiry_time: Date.now() + days * DAY_MS }),
      }),
    ).pipe(map(toCode));
  }

  retire(accountId: string, id: string): Observable<void> {
    return this.requests
      .send(accountId, 'DELETE', `${CODES_PATH}/${encodeURIComponent(id)}`)
      .pipe(
        map(() => undefined),
        catchError((error: unknown) =>
          error instanceof ServerAdminError && error.failure === 'not-found'
            ? of(undefined)
            : throwError(() => error),
        ),
      );
  }

  signUpMode(accountId: string): Observable<SignUpMode | null> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => new ServerAdminError('not-signed-in'));
      }
      // Without the access token: Synapse refuses a sign-up that has one.
      return from(
        client.http.request(
          Method.Post,
          '/register',
          undefined,
          {},
          { prefix: ClientPrefix.V3, localTimeoutMs: READ_TIMEOUT_MS },
        ),
      ).pipe(
        map(() => null),
        catchError((error: unknown) => of(modeFromRefusal(error))),
      );
    });
  }
}

function toCode(raw: RawCode): SignUpCode {
  return {
    id: raw.token,
    code: raw.token,
    accountsAllowed: raw.uses_allowed ?? null,
    accountsCreated: raw.completed,
    endsAt: raw.expiry_time ?? null,
    revoked: false,
  };
}

/** A server refuses an empty sign-up, and how it does so tells what it asks for. */
function modeFromRefusal(error: unknown): SignUpMode | null {
  if (!(error instanceof MatrixError)) return null;
  if (error.httpStatus === 403 && error.errcode === 'M_FORBIDDEN') return 'off';
  const { flows } = error.data;
  if (error.httpStatus !== 401 || !Array.isArray(flows)) return null;
  const asksForCode = flows
    .flatMap((flow: { stages?: unknown } | null) => flow?.stages)
    .some((stage) => CODE_STAGES.has(stage));
  return asksForCode ? 'code' : 'open';
}
