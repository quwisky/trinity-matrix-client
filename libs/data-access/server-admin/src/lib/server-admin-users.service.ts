import { Injectable, inject } from '@angular/core';
import { Observable, concatMap, map, throwError } from 'rxjs';
import {
  PAGE_SIZE,
  nextPage,
  type AdminPage,
  type RawNextPage,
} from './admin-page.model';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';

export interface AdminUserSummary {
  readonly userId: string;
  readonly displayName: string | null;
  readonly avatarMxc: string | null;
  readonly admin: boolean;
  readonly locked: boolean;
  readonly deactivated: boolean;
}

export interface AdminUser extends AdminUserSummary {
  /** Null when the server doesn't say. */
  readonly suspended: boolean | null;
  /** In milliseconds. */
  readonly createdAt: number | null;
  /** The bridge that manages the account. */
  readonly bridgeId: string | null;
}

export interface AdminDevice {
  readonly deviceId: string;
  readonly name: string | null;
  /** In milliseconds. */
  readonly lastSeenAt: number | null;
  readonly lastSeenIp: string | null;
}

interface RawUser {
  readonly name: string;
  readonly displayname?: string | null;
  readonly avatar_url?: string | null;
  readonly admin?: boolean | number;
  readonly locked?: boolean;
  readonly deactivated?: boolean | number;
  readonly suspended?: boolean;
  /** In seconds about one user, in milliseconds in the list of users. */
  readonly creation_ts?: number | null;
  readonly appservice_id?: string | null;
}

interface RawDevice {
  readonly device_id: string;
  readonly display_name?: string | null;
  readonly last_seen_ts?: number | null;
  readonly last_seen_ip?: string | null;
}

/** The accounts on a homeserver. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminUsersService {
  private readonly requests = inject(ServerAdminRequests);

  users(
    accountId: string,
    query: { search: string; deactivated: boolean; from: string | null },
  ): Observable<AdminPage<AdminUserSummary>> {
    const { search, deactivated, from } = query;
    return this.requests
      .get<RawNextPage & { readonly users: readonly RawUser[] }>(
        accountId,
        '/v3/users',
        {
          limit: PAGE_SIZE,
          // The server leaves locked users out unless asked, and they must stay findable.
          locked: true,
          ...(search && { name: search }),
          // Without the parameter the server returns both.
          ...(!deactivated && { deactivated: false }),
          ...(from !== null && { from }),
        },
      )
      .pipe(
        map((page) => ({
          items: page.users.map(toSummary),
          next: nextPage(page),
        })),
      );
  }

  user(accountId: string, userId: string): Observable<AdminUser> {
    return this.requests
      .get<RawUser>(accountId, userPath(userId))
      .pipe(map(toUser));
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

  /** A locked user stays signed in but can't use the account. */
  setLocked(
    accountId: string,
    userId: string,
    locked: boolean,
  ): Observable<void> {
    const path = userPath(userId);
    return this.change(
      accountId,
      userId,
      // Read first: the PUT would create a user who doesn't exist.
      () =>
        this.requests
          .get(accountId, path)
          .pipe(
            concatMap(() =>
              this.requests.send(accountId, 'PUT', path, { locked }),
            ),
          ),
    );
  }

  resetPassword(
    accountId: string,
    userId: string,
    change: { newPassword: string; signOutDevices: boolean },
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `/v1/reset_password/${encodeURIComponent(userId)}`,
        {
          new_password: change.newPassword,
          logout_devices: change.signOutDevices,
        },
      ),
    );
  }

  signOutDevice(
    accountId: string,
    userId: string,
    deviceId: string,
  ): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'DELETE',
        `${userPath(userId)}/devices/${encodeURIComponent(deviceId)}`,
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

  /** Signs the user out of everything, without erasing what they sent. */
  deactivate(accountId: string, userId: string): Observable<void> {
    return this.change(accountId, userId, () =>
      this.requests.send(
        accountId,
        'POST',
        `/v1/deactivate/${encodeURIComponent(userId)}`,
        { erase: false },
      ),
    );
  }

  /** No admin changes their own account here. */
  private change(
    accountId: string,
    userId: string,
    request: () => Observable<unknown>,
  ): Observable<void> {
    return userId === accountId
      ? throwError(() => new ServerAdminError('own-account'))
      : request().pipe(map(() => undefined));
  }
}

function userPath(userId: string): string {
  return `/v2/users/${encodeURIComponent(userId)}`;
}

function toSummary(raw: RawUser): AdminUserSummary {
  return {
    userId: raw.name,
    displayName: raw.displayname || null,
    avatarMxc: raw.avatar_url || null,
    admin: !!raw.admin,
    locked: !!raw.locked,
    deactivated: !!raw.deactivated,
  };
}

function toDevice(raw: RawDevice): AdminDevice {
  return {
    deviceId: raw.device_id,
    name: raw.display_name || null,
    lastSeenAt: raw.last_seen_ts ?? null,
    lastSeenIp: raw.last_seen_ip || null,
  };
}

function toUser(raw: RawUser): AdminUser {
  return {
    ...toSummary(raw),
    suspended: raw.suspended ?? null,
    createdAt: raw.creation_ts == null ? null : raw.creation_ts * 1000,
    bridgeId: raw.appservice_id || null,
  };
}
