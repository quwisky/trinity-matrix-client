import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminReportsService,
  type AdminPage,
  type MessageReport,
  type PersonReport,
  type ReportKind,
} from '@trinity/data-access/server-admin';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import { NEVER, Observable, tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { PagedList } from '../shared/paged-list';
import { serverAdminTranslator } from '../shared/server-admin-translator';

/**
 * The acting account's reports. Provided by ServerAdminPage, so the lists outlive the page of a
 * report and end with the area.
 */
@Injectable()
export class ReportsStore {
  private readonly reports = inject(ServerAdminReportsService);
  private readonly access = inject(ServerAdminAccessService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly loadFailure = computed(() =>
    matrixRequestErrorHandling(
      'load server reports',
      this.translate(),
      this.translate()('serverAdmin.reports.loadFailed'),
    ),
  );

  /** The acting account; null unless it is known to be an admin. */
  private readonly adminId = computed(() => {
    const accountId = this.nav.accountId();
    return accountId !== null && this.access.access().get(accountId) === 'admin'
      ? accountId
      : null;
  });

  /** Which list is shown. */
  readonly kind = signal<ReportKind>('message');
  readonly messages = new PagedList<MessageReport>(
    (from) =>
      this.asAdmin((accountId) => this.reports.messageReports(accountId, from)),
    ({ id }) => id,
  );
  readonly people = new PagedList<PersonReport>(
    (from) =>
      this.asAdmin((accountId) => this.reports.personReports(accountId, from)),
    ({ id }) => id,
  );

  constructor() {
    effect(() => {
      this.adminId();
      untracked(() => {
        this.messages.reload();
        this.people.reload();
      });
    });
  }

  /** Drop a report that is gone from the server. */
  remove(kind: ReportKind, id: number): void {
    (kind === 'message' ? this.messages : this.people).remove(id);
  }

  /** Why a list could not load, in the user's language. */
  failureText(error: unknown): string {
    return this.loadFailure().formatError(error);
  }

  /** Without an admin a list stays empty and loading, and nothing is sent. */
  private asAdmin<T>(
    load: (accountId: string) => Observable<AdminPage<T>>,
  ): Observable<AdminPage<T>> {
    const accountId = this.adminId();
    if (accountId === null) return NEVER;
    return load(accountId).pipe(
      tap({
        error: (error: unknown) => {
          if (!isUnsupported(error)) this.loadFailure().reportError(error);
        },
      }),
    );
  }
}

/** Whether the server has no such list. */
export function isUnsupported(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'unsupported';
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'not-found';
}
