import { Injectable, inject, untracked } from '@angular/core';
import { Observable, defer, finalize, map, of } from 'rxjs';
import type {
  AccountActions,
  NewAccount,
  NewAccountAnswer,
  PasswordResetAnswer,
  ReactivationAnswer,
} from './account-actions.model';
import {
  PAGE_SIZE,
  nextPage,
  type AdminPage,
  type RawNextPage,
} from './admin-page.model';
import type { AdminUser, AdminUserSummary } from './admin-user.model';
import { HomeserverAccounts } from './homeserver-accounts';
import { MasAccounts } from './mas-accounts';
import { MasUserDetails } from './mas-user-details';
import { changeOther } from './own-account';
import { userPath, type RawUser } from './raw-user';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { splitUserId } from './user-id';
import { visibleName } from './visible-name';

export interface AdminDevice {
  readonly deviceId: string;
  readonly name: string | null;
  /** In milliseconds. */
  readonly lastSeenAt: number | null;
}

interface RawDevice {
  readonly device_id: string;
  readonly display_name?: string | null;
  readonly last_seen_ts?: number | null;
}

/** The accounts on a homeserver. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminUsersService implements AccountActions {
  private readonly requests = inject(ServerAdminRequests);
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly masDetails = inject(MasUserDetails);
  private readonly homeserverAccounts = inject(HomeserverAccounts);
  private readonly masAccounts = inject(MasAccounts);
  /** The IDs of the accounts being created or reactivated, in lower case as the server has them. */
  private readonly underWay = new Set<string>();

  users(
    accountId: string,
    query: { search: string; deactivated: boolean; from: string | null },
  ): Observable<AdminPage<AdminUserSummary>> {
    const { deactivated, from } = query;
    const name = searchedName(query.search, accountId);
    return defer(() => {
      const session = untracked(() => this.sessions.sessionOf(accountId));
      const page = this.requests
        .get<RawNextPage & { readonly users: readonly RawUser[] }>(
          accountId,
          '/v3/users',
          {
            limit: PAGE_SIZE,
            // The server leaves locked users out unless asked, and they must stay findable.
            locked: true,
            ...(name && { name }),
            // With MAS, Synapse refuses a list that may have guests in it.
            ...(session && { guests: false }),
            // Without the parameter the server returns both.
            ...(!deactivated && { deactivated: false }),
            ...(from !== null && { from }),
          },
        )
        .pipe(
          map((raw) => ({
            items: raw.users.map(toSummary),
            next: nextPage(raw),
          })),
        );
      return session
        ? this.masDetails.markAdmins(accountId, session, page, from === null)
        : page;
    });
  }

  user(accountId: string, userId: string): Observable<AdminUser> {
    return defer(() => {
      const user = this.requests
        .get<RawUser>(accountId, userPath(userId))
        .pipe(map(toUser));
      return untracked(() => this.sessions.sessionOf(accountId))
        ? this.masDetails.complete(accountId, userId, user)
        : user;
    });
  }

  /** Newest first. */
  devices(
    accountId: string,
    userId: string,
  ): Observable<readonly AdminDevice[]> {
    return this.requests
      .get<{ readonly devices: readonly RawDevice[] }>(
        accountId,
        `${userPath(userId)}/devices`,
      )
      .pipe(
        map(({ devices }) =>
          devices
            .map(toDevice)
            .sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0)),
        ),
      );
  }

  /** The IDs of the rooms a user is in, all at once: the server has no pages for this. */
  joinedRooms(
    accountId: string,
    userId: string,
  ): Observable<readonly string[]> {
    return this.requests
      .get<{ readonly joined_rooms?: readonly string[] | null }>(
        accountId,
        `/v1/users/${encodeURIComponent(userId)}/joined_rooms`,
      )
      .pipe(
        map(({ joined_rooms }) => {
          if (!Array.isArray(joined_rooms)) {
            throw new ServerAdminError('unsupported');
          }
          return joined_rooms;
        }),
      );
  }

  create(accountId: string, account: NewAccount): Observable<NewAccountAnswer> {
    const userId = `@${account.username}:${splitUserId(accountId).server}`;
    return this.oneAtATime(userId, { kind: 'under-way' }, () =>
      this.accountsOf(accountId).create(accountId, account),
    );
  }

  reactivate(
    accountId: string,
    userId: string,
    newPassword: string | null,
  ): Observable<ReactivationAnswer> {
    return this.oneAtATime(userId, 'under-way', () =>
      this.accountsOf(accountId).reactivate(accountId, userId, newPassword),
    );
  }

  setLocked(
    accountId: string,
    userId: string,
    locked: boolean,
  ): Observable<void> {
    return defer(() =>
      this.accountsOf(accountId).setLocked(accountId, userId, locked),
    );
  }

  resetPassword(
    accountId: string,
    userId: string,
    change: { newPassword: string; signOutDevices: boolean },
  ): Observable<PasswordResetAnswer> {
    return defer(() =>
      this.accountsOf(accountId).resetPassword(accountId, userId, change),
    );
  }

  deactivate(accountId: string, userId: string): Observable<void> {
    return defer(() =>
      this.accountsOf(accountId).deactivate(accountId, userId),
    );
  }

  /** A suspended user can read messages but not send any. */
  setSuspended(
    accountId: string,
    userId: string,
    suspended: boolean,
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'PUT',
        `/v1/suspend/${encodeURIComponent(userId)}`,
        { suspend: suspended },
      ),
    );
  }

  signOutDevices(
    accountId: string,
    userId: string,
    deviceIds: readonly string[],
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `${userPath(userId)}/delete_devices`,
        { devices: deviceIds },
      ),
    );
  }

  /** Whoever keeps the accounts of the server. */
  private accountsOf(accountId: string): AccountActions {
    return untracked(() => this.sessions.sessionOf(accountId))
      ? this.masAccounts
      : this.homeserverAccounts;
  }

  /**
   * Answers `underWay` and sends nothing while another request for the same account runs: both
   * set its password, so the later one would win unseen. Unsubscribing doesn't stop a request
   * already sent but lets the next one through, so callers wait for the end.
   */
  private oneAtATime<T>(
    userId: string,
    underWay: T,
    request: () => Observable<T>,
  ): Observable<T> {
    return defer(() => {
      const id = userId.toLowerCase();
      if (this.underWay.has(id)) return of(underWay);
      this.underWay.add(id);
      return request().pipe(finalize(() => this.underWay.delete(id)));
    });
  }

  private change(
    accountId: string,
    userId: string,
    request: () => Observable<unknown>,
  ): Observable<void> {
    return changeOther(accountId, userId, request).pipe(map(() => undefined));
  }
}

/**
 * The server compares names and the part of an ID between `@` and `:`, never a whole ID. An ID of
 * another server stays whole, to match nobody rather than the local user of the same name.
 */
function searchedName(search: string, accountId: string): string {
  if (!search.startsWith('@')) return search;
  const [typed, own] = [splitUserId(search), splitUserId(accountId)];
  return own.server.toLowerCase().startsWith(typed.server.toLowerCase())
    ? typed.localpart
    : search;
}

function toSummary(raw: RawUser): AdminUserSummary {
  return {
    userId: raw.name,
    displayName: visibleName(raw.displayname),
    avatarMxc: raw.avatar_url || null,
    admin: !!raw.admin,
    locked: !!raw.locked,
    deactivated: !!raw.deactivated,
  };
}

function toDevice(raw: RawDevice): AdminDevice {
  return {
    deviceId: raw.device_id,
    name: visibleName(raw.display_name),
    lastSeenAt: raw.last_seen_ts ?? null,
  };
}

function toUser(raw: RawUser): AdminUser {
  return {
    ...toSummary(raw),
    suspended: raw.suspended ?? null,
    // Some servers send 0 for a time they never stored.
    createdAt: raw.creation_ts ? raw.creation_ts * 1000 : null,
    bridgeId: raw.appservice_id || null,
    manageable: 'yes',
  };
}
