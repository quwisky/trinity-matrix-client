import {
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
} from '@angular/core';
import {
  ServerAdminUsersService,
  type AdminUserSummary,
} from '@trinity/data-access/server-admin';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList } from '../shared/paged-list';

const TYPING_PAUSE_MS = 300;

/**
 * The users of the acting account's server, and what they are searched by. Provided by
 * ServerAdminPage, so all of it outlives the page of a user and ends with the area.
 *
 * Another account starts with an empty search: the text may name someone on the first server.
 */
@Injectable()
export class UsersStore {
  private readonly users = inject(ServerAdminUsersService);
  private readonly accountId = inject(ServerAdminNavigation).accountId;
  private readonly requests = new AdminListRequests(
    'load server users',
    'serverAdmin.users.loadFailed',
  );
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
  /** Whether deactivated users are listed too. */
  readonly deactivated = linkedSignal({
    source: this.accountId,
    computation: () => false,
  });
  readonly list = new PagedList<AdminUserSummary>(
    (from) =>
      this.requests.load((accountId) =>
        this.users.users(accountId, {
          search: this.settledSearch(),
          deactivated: this.deactivated(),
          from,
        }),
      ),
    ({ userId }) => userId,
  );
  readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );

  constructor() {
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
      this.deactivated();
      untracked(() => this.list.reload());
    });
  }

  /** Show what `accountId` changed about a user; one the filter now hides leaves the list. */
  update(
    accountId: string,
    userId: string,
    change: Partial<AdminUserSummary>,
  ): void {
    // Another account's list may be another server's.
    if (accountId !== this.accountId()) return;
    if (change.deactivated && !this.deactivated()) this.list.remove(userId);
    else this.list.update(userId, change);
  }
}
