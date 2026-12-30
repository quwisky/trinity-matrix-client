import {
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import type { AdminPage } from '@trinity/data-access/server-admin';
import type { Observable } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRequests } from './admin-list-requests';
import { PagedList } from './paged-list';

const TYPING_PAUSE_MS = 300;

/**
 * State that starts over with another acting account, but not while the account is only gone for a
 * moment, as when its client restarts. Call it in an injection context.
 */
export function perAccountSignal<T>(initial: T): WritableSignal<T> {
  const lastAccountId = linkedSignal<string | null, string | null>({
    source: inject(ServerAdminNavigation).accountId,
    computation: (accountId, previous) => accountId ?? previous?.value ?? null,
  });
  return linkedSignal({ source: lastAccountId, computation: () => initial });
}

/**
 * A list of the acting account's server and the text it is searched by. Build it in an injection
 * context.
 *
 * Another account starts with an empty search: the text may name someone on the first server.
 */
export class SearchedList<T> {
  private readonly requests: AdminListRequests;
  /** The text the rows answer; `search` is ahead of it while the user types. */
  private readonly settledSearch = perAccountSignal('');

  /** The text in the search field. */
  readonly search = perAccountSignal('');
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
    let listedFor: string | null = null;
    effect(() => {
      const adminId = this.requests.adminId();
      this.settledSearch();
      options.filter?.();
      // Another account's rows may be another server's.
      const keepItems = adminId === listedFor;
      listedFor = adminId;
      untracked(() => this.list.reload({ keepItems }));
    });
  }
}
