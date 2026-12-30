import { Injectable, computed, inject, linkedSignal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  ServerAdminReportsService,
  ServerAdminUsersService,
  type AdminUser,
  type MessageReport,
  type ReportKind,
  type ReportedContent,
} from '@trinity/data-access/server-admin';
import { reportMatrixRequestFailure } from '@trinity/util/matrix';
import {
  Observable,
  Subject,
  catchError,
  defaultIfEmpty,
  defer,
  filter,
  map,
  mergeMap,
  of,
  switchMap,
  takeUntil,
  tap,
} from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AddressedItem, type ItemView } from '../shared/addressed-item';
import { LeftChanges, type AcceptedChange } from '../shared/left-changes';
import {
  isNotFound,
  loadFailureReporter,
} from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { ReportsStore } from './reports-store';

/** Which report the address names, and the account it is read as. */
interface ReportAddress {
  readonly accountId: string;
  readonly kind: ReportKind;
  readonly id: number;
}

/** What the page shows of a report of either kind. */
export interface ShownReport {
  /** Null when the server no longer knows who sent the message. */
  readonly personId: string | null;
  readonly reporterId: string;
  readonly reason: string | null;
  readonly receivedAt: number | null;
  /** Null for a reported person. */
  readonly message: {
    readonly roomId: string;
    /** The message to open. */
    readonly eventId: string;
    readonly room: string;
    readonly content: ReportedContent;
    readonly canOpen: boolean;
  } | null;
}

type View =
  | Exclude<
      ItemView<{ readonly report: ShownReport }>,
      { readonly kind: 'not-found' }
    >
  | { readonly kind: 'dismissed' };

/** The report the address names and the reported person's account. Provided by ReportPage. */
@Injectable()
export class ReportState {
  private readonly reports = inject(ServerAdminReportsService);
  private readonly users = inject(ServerAdminUsersService);
  private readonly store = inject(ReportsStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly reportFailure = loadFailureReporter();
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });
  /** Whose account the page is about, also while it is being read. */
  private personId: string | null = null;
  /** Whether `user` holds a change that no reading has confirmed yet. */
  private isUserChanged = false;
  /** Ends the reading of an account under way, whose answer may be older than the next one's. */
  private readonly newerRead$ = new Subject<void>();

  readonly address = computed<ReportAddress | null>(
    () => {
      const accountId = this.nav.accountId();
      return accountId === null
        ? null
        : {
            accountId,
            // The route admits only these two.
            kind: this.params().get('kind') as ReportKind,
            id: Number(this.params().get('id')),
          };
    },
    {
      equal: (a, b) =>
        a?.accountId === b?.accountId && a?.kind === b?.kind && a?.id === b?.id,
    },
  );
  /** The reported person's account; null when it isn't on this server or can't be read. */
  readonly user = linkedSignal<ReportAddress | null, AdminUser | null>({
    source: this.address,
    computation: () => null,
  });
  /** Why the person's account could not be read. */
  readonly userFailure = linkedSignal<ReportAddress | null, string | null>({
    source: this.address,
    computation: () => null,
  });
  private readonly item = new AddressedItem<
    ReportAddress,
    { readonly report: ShownReport }
  >({
    address: this.address,
    read: (address) => this.read(address),
    name: 'server report',
    fallbackKey: 'serverAdmin.report.loadFailed',
  });
  readonly loading = this.item.loading;
  readonly view = computed<View>(() => {
    const view = this.item.view();
    if (view.kind !== 'not-found') return view;
    const listed = this.purgedReport();
    if (listed) return { kind: 'loaded', report: listed, outdated: null };
    const { loading, items } = this.store.messages;
    return this.address()?.kind === 'message' && loading() && !items().length
      ? { kind: 'loading' }
      : { kind: 'dismissed' };
  });

  /** The person's server when it is not the acting account's. */
  readonly otherServer = computed(() => {
    const view = this.view();
    const personId = view.kind === 'loaded' ? view.report.personId : null;
    return personId === null || this.isOnThisServer(personId)
      ? null
      : serverNameOfUserId(personId);
  });

  constructor() {
    inject(LeftChanges)
      .made$.pipe(
        filter(
          ({ accountId, id }) =>
            id === this.personId && this.isOnThisServer(accountId),
        ),
        mergeMap(({ id, change }) => this.reloadUser(id, change)),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  load(): void {
    this.item.load();
  }

  /** Read the report again after a change the server may not have accepted. Never fails. */
  recheck(): Observable<unknown> {
    return this.item.reload(null);
  }

  /**
   * Show a change the server accepted and read the person again. Never fails: when they can't be
   * read, the page says that what it shows is outdated. A null `change` is for one the server may
   * not have accepted: they then stay as they are until the answer.
   */
  reloadUser(
    personId: string,
    change: AcceptedChange | null,
  ): Observable<unknown> {
    return defer(() => {
      if (change !== null) {
        this.user.update((user) => user && { ...user, ...change.user });
        this.isUserChanged = true;
      }
      return this.readUser(personId, (error) => {
        reportMatrixRequestFailure('reload a reported account', error);
        return this.isUserChanged
          ? this.translate()('serverAdmin.reloadFailed')
          : this.userFailure();
      });
    });
  }

  /** The report, once the person's account was read too; one that is gone leaves the list. */
  private read(
    address: ReportAddress,
  ): Observable<{ readonly report: ShownReport }> {
    this.newerRead$.next();
    // Read again, the person stays until the answer.
    if (this.item.view().kind !== 'loaded') {
      this.personId = null;
      this.isUserChanged = false;
      this.user.set(null);
      this.userFailure.set(null);
    }
    return this.readReport(address).pipe(
      switchMap((report) => {
        this.personId = report.personId;
        return this.loadUser(report.personId).pipe(map(() => ({ report })));
      }),
      tap({
        error: (error: unknown) => {
          if (isNotFound(error) && !this.purgedReport()) {
            this.store.remove(address.kind, address.id);
          }
        },
      }),
    );
  }

  /** Never fails: the report is worth showing without the account. */
  private loadUser(personId: string | null): Observable<unknown> {
    return this.readUser(personId, (error) =>
      this.reportFailure(
        error,
        'load a reported account',
        'serverAdmin.report.loadUserFailed',
      ),
    );
  }

  private readUser(
    personId: string | null,
    /** Words the failure for the page. */
    onFailure: (error: unknown) => string | null,
  ): Observable<unknown> {
    const accountId = this.nav.accountId();
    if (
      accountId === null ||
      personId === null ||
      !this.isOnThisServer(personId)
    ) {
      return of(null);
    }
    return defer(() => {
      this.newerRead$.next();
      return this.users
        .user(accountId, personId)
        .pipe(takeUntil(this.newerRead$));
    }).pipe(
      tap((user) => {
        this.isUserChanged = false;
        this.user.set(user);
        this.userFailure.set(null);
      }),
      catchError((error: unknown) => {
        if (isNotFound(error)) this.user.set(null);
        else this.userFailure.set(onFailure(error));
        return of(null);
      }),
      // A report whose person is being read anew is worth showing meanwhile.
      defaultIfEmpty(null),
    );
  }

  private readReport({
    accountId,
    kind,
    id,
  }: ReportAddress): Observable<ShownReport> {
    return kind === 'message'
      ? this.reports
          .messageReport(accountId, id)
          .pipe(
            map(({ report, messageId, content, joined }) =>
              shownMessageReport(report, messageId, content, joined),
            ),
          )
      : this.reports.personReport(accountId, id).pipe(
          map((report) => ({
            ...report,
            personId: report.userId,
            message: null,
          })),
        );
  }

  /**
   * The list's own record of a report whose message the server has purged. The list still
   * holds it, without a sender, while asking for it alone answers "not found".
   */
  private purgedReport(): ShownReport | null {
    const address = this.address();
    if (address?.kind !== 'message') return null;
    const listed = this.store.messages
      .items()
      .find(({ id }) => id === address.id);
    return listed?.senderId === null
      ? shownMessageReport(listed, listed.eventId, { kind: 'gone' }, false)
      : null;
  }

  private isOnThisServer(userId: string): boolean {
    return (
      serverNameOfUserId(userId) ===
      serverNameOfUserId(this.nav.accountId() ?? '')
    );
  }
}

function shownMessageReport(
  report: MessageReport,
  messageId: string,
  content: ReportedContent,
  joined: boolean,
): ShownReport {
  return {
    personId: report.senderId,
    reporterId: report.reporterId,
    reason: report.reason,
    receivedAt: report.receivedAt,
    message: {
      roomId: report.roomId,
      eventId: messageId,
      room: report.roomName ?? report.roomId,
      content,
      canOpen: joined && content.kind !== 'gone',
    },
  };
}
