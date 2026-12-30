import {
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
  type Signal,
} from '@angular/core';
import type { AdminPage } from '@trinity/data-access/server-admin';
import type { Observable } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRequests } from './admin-list-requests';
import { PagedList } from './paged-list';

const TYPING_PAUSE_MS = 300;

/**
 * A list of the acting account's server and the text it is searched by. Build it in an injection
 * context.
 *
 * Another account starts with an empty search: the text may name someone on the first server.
 */
export class SearchedList<T> {
  private readonly accountId = inject(ServerAdminNavigation).accountId;
  private readonly requests: AdminListRequests;
  /** The text the rows answer; `search` is ahead of it while the user types. */
  private readonly settledSearch = linkedSignal({
    source: this.accountId,
    computation: () => '',
  });

  /** The text in the search field. */
  readonly search = linkedSignal({
    source: this.accountId,
    computation: () => '',
  });
  readonly list: PagedList<T>;
  /** Why the list could not load, in the user's language. */
  readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );
  /**
   * Whether there is a result to announce. Not while loading, so that the same result of another
   * search is announced again.
   */
  readonly isSettled = computed(
    () => !this.list.loading() && this.list.error() === null,
  );

  constructor(options: {
    /** Names the request in a diagnostic, so without any ID. */
    readonly operation: string;
    readonly fallbackKey: string;
    readonly fetch: (
      accountId: string,
      query: { readonly search: string; readonly from: string | null },
    ) => Observable<AdminPage<T>>;
    readonly key: (item: T) => string;
    /** What else `fetch` reads: a change starts the list over. */
    readonly filter?: Signal<unknown>;
  }) {
    this.requests = new AdminListRequests(
      options.operation,
      options.fallbackKey,
    );
    this.list = new PagedList<T>(
      (from) =>
        this.requests.load((accountId) =>
          options.fetch(accountId, { search: this.settledSearch(), from }),
        ),
      options.key,
    );
    effect((onCleanup) => {
      this.search();
      const timer = setTimeout(
        () => this.settledSearch.set(this.search().trim()),
        TYPING_PAUSE_MS,
      );
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      this.requests.adminId();
      this.settledSearch();
      options.filter?.();
      untracked(() => this.list.reload());
    });
  }
}
