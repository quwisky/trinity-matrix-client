import { Injectable, inject } from '@angular/core';
import {
  ServerAdminUsersService,
  type AdminUserSummary,
} from '@trinity/data-access/server-admin';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { SearchedList, perAccountSignal } from '../shared/searched-list';

/**
 * The users of the acting account's server, and what they are searched by. Provided by
 * ServerAdminPage, so all of it outlives the page of a user and ends with the area.
 */
@Injectable()
export class UsersStore {
  private readonly users = inject(ServerAdminUsersService);
  private readonly accountId = inject(ServerAdminNavigation).accountId;

  /** Whether deactivated users are listed too. */
  readonly deactivated = perAccountSignal(false);
  private readonly searched = new SearchedList<AdminUserSummary>({
    operation: 'load server users',
    fallbackKey: 'serverAdmin.users.loadFailed',
    fetch: (accountId, query) =>
      this.users.users(accountId, {
        ...query,
        deactivated: this.deactivated(),
      }),
    key: ({ userId }) => userId,
    filter: this.deactivated,
  });
  readonly search = this.searched.search;
  readonly list = this.searched.list;
  readonly failure = this.searched.failure;
  readonly isSettled = this.searched.isSettled;

  /** Show the state the server has just given to `accountId`, when the user's row says otherwise. */
  refresh(
    accountId: string,
    { userId, locked, deactivated }: AdminUserSummary,
  ): void {
    const row = this.list.items().find((user) => user.userId === userId);
    if (row && (row.locked !== locked || row.deactivated !== deactivated)) {
      this.update(accountId, userId, { locked, deactivated });
    }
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

  /** Read the list again after `accountId` may have added someone to it. */
  reload(accountId: string): void {
    // Another account's list may be another server's.
    if (accountId === this.accountId()) this.list.reload({ keepItems: true });
  }
}
