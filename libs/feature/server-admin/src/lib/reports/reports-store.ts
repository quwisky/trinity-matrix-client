import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import {
  ServerAdminReportsService,
  type MessageReport,
  type PersonReport,
  type ReportKind,
} from '@trinity/data-access/server-admin';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList } from '../shared/paged-list';

/**
 * The acting account's reports. Provided by ServerAdminPage, so the lists outlive the page of a
 * report and end with the area.
 */
@Injectable()
export class ReportsStore {
  private readonly reports = inject(ServerAdminReportsService);
  private readonly requests = new AdminListRequests(
    'load server reports',
    'serverAdmin.reports.loadFailed',
  );

  /** Which list is shown. */
  readonly kind = signal<ReportKind>('message');
  readonly messages = new PagedList<MessageReport>(
    (from) =>
      this.requests.load((accountId) =>
        this.reports.messageReports(accountId, from),
      ),
    ({ id }) => id,
  );
  readonly people = new PagedList<PersonReport>(
    (from) =>
      this.requests.load((accountId) =>
        this.reports.personReports(accountId, from),
      ),
    ({ id }) => id,
  );

  constructor() {
    effect(() => {
      this.requests.adminId();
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

  /** Read the reports about messages again after `accountId` made the server drop some. */
  reloadMessages(accountId: string): void {
    // Another account's list may be another server's.
    if (accountId === this.requests.adminId()) this.messages.reload();
  }

  /** Why a list could not load, in the user's language. */
  failureText(error: unknown): string | null {
    return this.requests.failureText(error);
  }
}
