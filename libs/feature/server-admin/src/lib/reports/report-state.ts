import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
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
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import {
  Observable,
  Subscription,
  catchError,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { ReportsStore, isNotFound } from './reports-store';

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
  readonly receivedAt: number;
  /** Null for a reported person. */
  readonly message: {
    readonly roomId: string;
    readonly eventId: string;
    readonly room: string;
    readonly content: ReportedContent;
    readonly canOpen: boolean;
  } | null;
}

type Answer =
  | { readonly kind: 'loaded'; readonly report: ShownReport }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'failed'; readonly text: string };

type View =
  | Exclude<Answer, { readonly kind: 'not-found' }>
  | { readonly kind: 'loading' | 'dismissed' };

/** The report the address names and the reported person's account. Provided by ReportPage. */
@Injectable()
export class ReportState {
  private readonly reports = inject(ServerAdminReportsService);
  private readonly users = inject(ServerAdminUsersService);
  private readonly store = inject(ReportsStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });

  /** Null until the first answer. */
  private readonly answer = signal<Answer | null>(null);
  private request = Subscription.EMPTY;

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
  readonly user = signal<AdminUser | null>(null);
  /** Why the person's account could not be read. */
  readonly userFailure = signal<string | null>(null);
  readonly loading = signal(false);
  readonly view = computed<View>(() => {
    const answer = this.answer();
    if (answer === null) return { kind: 'loading' };
    if (answer.kind !== 'not-found') return answer;
    const listed = this.purgedReport();
    if (listed) return { kind: 'loaded', report: listed };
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
    effect(() => {
      this.address();
      untracked(() => {
        this.answer.set(null);
        this.load();
      });
    });
  }

  /** Keeps what is shown until the answer, so Try again keeps focus. */
  load(): void {
    this.request.unsubscribe();
    this.user.set(null);
    this.userFailure.set(null);
    const address = this.address();
    if (address === null) return;
    this.loading.set(true);
    this.request = this.readReport(address)
      .pipe(
        switchMap((report) =>
          this.loadUser(report.personId).pipe(map(() => report)),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (report) => this.settle({ kind: 'loaded', report }),
        error: (error: unknown) => {
          if (isNotFound(error)) {
            if (!this.purgedReport()) {
              this.store.remove(address.kind, address.id);
            }
            this.settle({ kind: 'not-found' });
            return;
          }
          const text = this.reportFailure(
            error,
            'load a server report',
            'serverAdmin.report.loadFailed',
          );
          this.settle({ kind: 'failed', text });
        },
      });
  }

  /** Never fails: the report is worth showing without the account. */
  loadUser(personId: string | null): Observable<unknown> {
    const accountId = this.nav.accountId();
    if (
      accountId === null ||
      personId === null ||
      !this.isOnThisServer(personId)
    ) {
      return of(null);
    }
    return this.users.user(accountId, personId).pipe(
      catchError((error: unknown) => {
        if (!isNotFound(error)) {
          this.userFailure.set(
            this.reportFailure(
              error,
              'load a reported account',
              'serverAdmin.report.loadUserFailed',
            ),
          );
        }
        return of(null);
      }),
      tap((user) => this.user.set(user)),
    );
  }

  private settle(answer: Answer): void {
    this.loading.set(false);
    this.answer.set(answer);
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
            map(({ report, content, joined }) =>
              shownMessageReport(report, content, joined),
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
      ? shownMessageReport(listed, { kind: 'gone' }, false)
      : null;
  }

  private isOnThisServer(userId: string): boolean {
    return (
      serverNameOfUserId(userId) ===
      serverNameOfUserId(this.nav.accountId() ?? '')
    );
  }

  private reportFailure(
    error: unknown,
    operation: string,
    fallbackKey: string,
  ): string {
    const text = this.translate();
    const handling = matrixRequestErrorHandling(
      operation,
      text,
      text(fallbackKey),
    );
    handling.reportError(error);
    return handling.formatError(error);
  }
}

function shownMessageReport(
  report: MessageReport,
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
      eventId: report.eventId,
      room: report.roomName ?? report.roomId,
      content,
      canOpen: joined && content.kind !== 'gone',
    },
  };
}
