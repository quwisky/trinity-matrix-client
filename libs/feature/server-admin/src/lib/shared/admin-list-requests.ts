import { computed, inject } from '@angular/core';
import {
  ServerAdminAccessService,
  ServerAdminError,
  type AdminPage,
} from '@trinity/data-access/server-admin';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import { NEVER, Observable, tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { serverAdminTranslator } from './server-admin-translator';

/** Sends the requests of one kind of list as the acting account. Build it in an injection context. */
export class AdminListRequests {
  private readonly access = inject(ServerAdminAccessService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly loadFailure = computed(() =>
    matrixRequestErrorHandling(
      this.operation,
      this.translate(),
      this.translate()(this.fallbackKey),
    ),
  );

  /** The acting account; null unless it is known to be an admin. */
  readonly adminId = computed(() => {
    const accountId = this.nav.accountId();
    return accountId !== null && this.access.access().get(accountId) === 'admin'
      ? accountId
      : null;
  });

  constructor(
    private readonly operation: string,
    private readonly fallbackKey: string,
  ) {}

  /** Without an admin a list stays empty and loading, and nothing is sent. */
  load<T>(
    request: (accountId: string) => Observable<AdminPage<T>>,
  ): Observable<AdminPage<T>> {
    const accountId = this.adminId();
    if (accountId === null) return NEVER;
    return request(accountId).pipe(
      tap({
        error: (error: unknown) => {
          if (!isUnsupported(error)) this.loadFailure().reportError(error);
        },
      }),
    );
  }

  /** Why a list could not load; null without an error, or when the server has no such list. */
  failureText(error: unknown): string | null {
    return error === null || isUnsupported(error)
      ? null
      : this.loadFailure().formatError(error);
  }
}

/** Whether the server has no such list. */
export function isUnsupported(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'unsupported';
}
