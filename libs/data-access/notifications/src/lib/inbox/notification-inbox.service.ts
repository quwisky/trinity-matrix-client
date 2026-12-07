import { Injectable, computed, inject, signal, untracked } from '@angular/core';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { latestGuard } from '@trinity/util/ui';
import { ClientEvent, SyncState } from 'matrix-js-sdk';
import {
  EMPTY,
  Observable,
  catchError,
  concatMap,
  defer,
  finalize,
  first,
  fromEvent,
  map,
  merge,
  of,
  reduce,
  switchMap,
  tap,
  timeout,
} from 'rxjs';
import {
  InboxJudge,
  type Judged,
  type Load,
  type ServerRow,
} from './inbox-judge';
import {
  mergeInboxRows,
  type InboxLoadResult,
  type InboxRow,
  type InboxTab,
} from './inbox-rows';
import { fetchNotificationsPage } from './matrix-inbox.adapter';
import { MentionInboxPreferences } from './mention-inbox.preferences';
import type { MentionCursor } from './mention-index-store';
import { MentionIndexService } from './mention-index.service';
import { STEP_LIMIT_MS } from './step-limit';

const SERVER_PAGE_SIZE = 50;
const SERVER_PAGES_PER_LOAD = 3;
const INDEX_PAGE_SIZE = 50;

const shownRows = (judged: readonly Judged[]): readonly ServerRow[] =>
  judged.flatMap((result) => (result.kind === 'shown' ? [result] : []));

const hasRooms = (state: SyncState | null): boolean =>
  state === SyncState.Prepared || state === SyncState.Syncing;

/**
 * The inbox's rows for the active account, in memory only. Not live: rows change on `refresh`
 * and `loadMore`, and once when the first server sync can name rows built without it. `disconnect`
 * drops them, which also drops decrypted text.
 */
@Injectable({ providedIn: 'root' })
export class NotificationInboxService {
  private readonly matrix = inject(MatrixClientService);
  private readonly mentionIndex = inject(MentionIndexService);
  private readonly preferences = inject(MentionInboxPreferences);
  private readonly guard = latestGuard();

  private readonly serverRows = signal<ReadonlyMap<string, ServerRow>>(
    new Map(),
  );
  private readonly indexRows = signal<readonly InboxRow[]>([]);
  private readonly serverToken = signal<string | null>(null);
  private readonly indexCursor = signal<MentionCursor | null>(null);
  private readonly statusState = signal<
    'idle' | 'loading' | 'ready' | 'failed'
  >('idle');
  private readonly serverFailed = signal(false);
  private readonly lastLoadState = signal<InboxLoadResult | null>(null);
  /** The account that has a row its first server sync could still name or remove. */
  private readonly awaitingSync = signal<string | null>(null);
  private readonly judging = new InboxJudge(
    (token) => this.guard.isCurrent(token),
    this.awaitingSync,
  );

  private readonly projection = projectFromClient({
    id: 'notifications.inbox',
    matrix: this.matrix,
    reset: () => this.clear(),
  });

  readonly all = computed(() =>
    mergeInboxRows([...this.serverRows().values()].map(({ row }) => row)),
  );
  readonly mentions = computed(() => {
    const server = this.serverRows();
    return mergeInboxRows(
      [...server.values()]
        .filter(({ highlighted }) => highlighted)
        .map(({ row }) => row),
      // Rows the server also lists read as its rows do; the room answers only for the others.
      this.indexRows().map((row) => server.get(row.eventId)?.row ?? row),
    );
  });
  /** Server rows that can't be judged. One the index holds was judged when recorded. */
  readonly uncheckedCount = computed(() => {
    const held = new Set(this.indexRows().map((row) => row.eventId));
    return [...this.serverRows().values()].filter(
      ({ row, undecryptable }) => undecryptable && !held.has(row.eventId),
    ).length;
  });
  /** `idle` asks the view to load, which is also how rows waiting on the first sync get redone. */
  readonly status = computed(() => {
    const accountId = this.awaitingSync();
    return accountId && this.matrix.serverSynced(accountId)
      ? 'idle'
      : this.statusState();
  });
  readonly serverListFailed = this.serverFailed.asReadonly();
  readonly serverHasMore = computed(() => this.serverToken() !== null);
  readonly hasMore = computed(
    () => this.serverHasMore() || this.indexCursor() !== null,
  );
  readonly lastLoad = this.lastLoadState.asReadonly();

  connect(): void {
    this.projection.connect();
  }

  disconnect(): void {
    this.projection.disconnect();
  }

  /** Loads one server page and one index page. Old rows stay until each answer lands. */
  refresh(): Observable<void> {
    return defer(() => {
      const load = this.begin();
      if (!load) return of(undefined);
      this.awaitingSync.set(null);
      if (!load.useIndex) {
        this.indexRows.set([]);
        this.indexCursor.set(null);
      }
      return this.finish(
        load,
        this.roomsPrepared(load).pipe(
          switchMap(() =>
            this.guard.isCurrent(load.token)
              ? this.fetch(
                  this.serverPage(load, null, true),
                  this.indexPage(load, null, true),
                )
              : of(0),
          ),
        ),
      );
    });
  }

  /** Fetches until a page adds a row to `tab`, or the limit, or the end. */
  loadMore(tab: InboxTab): Observable<void> {
    return defer(() => {
      const status = this.statusState();
      // Load more would append to a list a running Refresh is about to replace.
      if (status === 'idle' || status === 'loading') return of(undefined);
      const load = this.begin();
      if (!load) return of(undefined);
      const pages = tab === 'all' ? 1 : SERVER_PAGES_PER_LOAD;
      return this.finish(
        load,
        this.takePages(load, tab, pages, 0).pipe(
          // A stale load answers null, which `begin` already set.
          tap((result) => {
            if (result) this.lastLoadState.set(result);
          }),
        ),
      );
    });
  }

  private clear(): void {
    this.guard.invalidate();
    this.serverRows.set(new Map());
    this.indexRows.set([]);
    this.serverToken.set(null);
    this.indexCursor.set(null);
    this.serverFailed.set(false);
    this.lastLoadState.set(null);
    this.awaitingSync.set(null);
    this.statusState.set('idle');
    // A computed keeps its last value until it's next read, and those rows hold decrypted text.
    untracked(() => {
      this.all();
      this.mentions();
    });
  }

  private begin(): Load | null {
    const client = this.projection.client();
    const accountId = client?.getUserId();
    if (!client || !accountId) return null;
    this.lastLoadState.set(null);
    this.statusState.set('loading');
    return {
      client,
      accountId,
      token: this.guard.next(),
      useIndex: this.preferences.recordAllowed(),
    };
  }

  /**
   * A row judged before the room list exists has only raw IDs to show, so loading waits for the
   * list. Not for good: an offline client still needs its list or the failed state.
   */
  private roomsPrepared({ client, accountId }: Load): Observable<unknown> {
    return this.matrix.roomsPrepared(accountId) ||
      hasRooms(client.getSyncState())
      ? of(undefined)
      : fromEvent(client, ClientEvent.Sync, (state: SyncState) => state).pipe(
          first(hasRooms),
          timeout({ first: STEP_LIMIT_MS, with: () => of(undefined) }),
        );
  }

  /** Settles before answering, and also when the subscriber leaves early. */
  private finish(load: Load, work: Observable<unknown>): Observable<void> {
    const settle = (): void => {
      if (this.guard.isCurrent(load.token)) {
        const nothing = !this.all().length && !this.mentions().length;
        this.statusState.set(
          this.serverFailed() && nothing ? 'failed' : 'ready',
        );
      }
    };
    return work.pipe(
      tap({ next: settle }),
      finalize(settle),
      map(() => undefined),
    );
  }

  private takePages(
    load: Load,
    tab: InboxTab,
    pagesLeft: number,
    checked: number,
  ): Observable<InboxLoadResult | null> {
    const rows = tab === 'all' ? this.all : this.mentions;
    const before = rows().length;
    const token = this.serverToken();
    const cursor = this.indexCursor();
    return this.fetch(
      token === null ? EMPTY : this.serverPage(load, token, false),
      tab === 'all' || cursor === null
        ? EMPTY
        : this.indexPage(load, cursor, false),
    ).pipe(
      switchMap((count) => {
        if (!this.guard.isCurrent(load.token)) return of(null);
        if (rows().length > before) return of({ kind: 'found' as const, tab });
        if (this.serverFailed()) return of(null);
        const more = tab === 'all' ? this.serverHasMore() : this.hasMore();
        if (!more) return of({ kind: 'end' as const, tab });
        const total = checked + count;
        return pagesLeft > 1
          ? this.takePages(load, tab, pagesLeft - 1, total)
          : of({ kind: 'limit' as const, checked: total, tab });
      }),
    );
  }

  /**
   * Each source lands as soon as it's judged, so neither waits for the other's answer. Judging
   * one page at a time keeps the decryption limit across the two. Emits the server rows checked.
   */
  private fetch(
    ...pages: readonly Observable<Observable<number>>[]
  ): Observable<number> {
    return merge(...pages).pipe(
      concatMap((judgeAndLand) => judgeAndLand),
      reduce((sum, count) => sum + count, 0),
    );
  }

  private serverPage(
    load: Load,
    token: string | null,
    replace: boolean,
  ): Observable<Observable<number>> {
    return defer(() =>
      fetchNotificationsPage(load.client, token, SERVER_PAGE_SIZE),
    ).pipe(
      map(({ entries, nextToken }) =>
        this.judging
          .judgeAll(load, entries, (entry, flags) =>
            this.judging.judgeEntry(load, flags, entry),
          )
          .pipe(
            map((judged) => {
              if (this.guard.isCurrent(load.token)) {
                this.forgetDropped(load, judged);
                const rows = shownRows(judged).map(
                  (shown) => [shown.row.eventId, shown] as const,
                );
                this.serverRows.update(
                  (current) => new Map([...(replace ? [] : current), ...rows]),
                );
                this.serverToken.set(nextToken);
                this.serverFailed.set(false);
              }
              return entries.length;
            }),
          ),
      ),
      catchError(() => {
        if (this.guard.isCurrent(load.token)) this.serverFailed.set(true);
        return EMPTY;
      }),
    );
  }

  private indexPage(
    load: Load,
    before: MentionCursor | null,
    replace: boolean,
  ): Observable<Observable<number>> {
    if (!load.useIndex) return EMPTY;
    return this.mentionIndex.page(load.accountId, before, INDEX_PAGE_SIZE).pipe(
      // A hung store reads as a failed one, and the inbox falls back to the server's list.
      timeout(STEP_LIMIT_MS),
      map((records) =>
        this.judging
          .judgeAll(load, records, (record, flags) =>
            this.judging.judgeRecord(load, flags, record),
          )
          .pipe(
            map((judged) => {
              if (this.guard.isCurrent(load.token)) {
                this.forgetDropped(load, judged);
                const rows = shownRows(judged).map(({ row }) => row);
                this.indexRows.update((current) =>
                  replace ? rows : [...current, ...rows],
                );
                const last = records.at(-1);
                this.indexCursor.set(
                  last && records.length >= INDEX_PAGE_SIZE ? last : null,
                );
              }
              return 0;
            }),
          ),
      ),
      catchError(() => {
        if (this.guard.isCurrent(load.token)) this.indexCursor.set(null);
        return EMPTY;
      }),
    );
  }

  /** Not waited for: the view must not depend on the store's answer. */
  private forgetDropped(load: Load, judged: readonly Judged[]): void {
    const eventIds = judged.flatMap((result) =>
      result.kind === 'dropped' ? [result.eventId] : [],
    );
    if (load.useIndex && eventIds.length) {
      this.mentionIndex
        .forget(load.accountId, eventIds)
        .subscribe({ error: () => undefined });
    }
  }
}
