import { Injectable, inject } from '@angular/core';
import { Observable, map, throwError } from 'rxjs';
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

interface RawUser {
  readonly name: string;
  readonly displayname?: string | null;
  readonly avatar_url?: string | null;
  readonly admin?: boolean | number;
  readonly locked?: boolean;
  readonly deactivated?: boolean | number;
  readonly suspended?: boolean;
  /** In seconds here, although the list of users has milliseconds. */
  readonly creation_ts?: number | null;
  readonly appservice_id?: string | null;
}

/** The accounts on a homeserver. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminUsersService {
  private readonly requests = inject(ServerAdminRequests);

  user(accountId: string, userId: string): Observable<AdminUser> {
    return this.requests
      .get<RawUser>(accountId, `/v2/users/${encodeURIComponent(userId)}`)
      .pipe(map(toUser));
  }

  /** A suspended user can read messages but not send any. */
  setSuspended(
    accountId: string,
    userId: string,
    suspended: boolean,
  ): Observable<void> {
    if (userId === accountId) {
      return throwError(() => new ServerAdminError('own-account'));
    }
    return this.requests
      .send(accountId, 'PUT', `/v1/suspend/${encodeURIComponent(userId)}`, {
        suspend: suspended,
      })
      .pipe(map(() => undefined));
  }
}

function toUser(raw: RawUser): AdminUser {
  return {
    userId: raw.name,
    displayName: raw.displayname || null,
    avatarMxc: raw.avatar_url || null,
    admin: !!raw.admin,
    locked: !!raw.locked,
    deactivated: !!raw.deactivated,
    suspended: raw.suspended ?? null,
    createdAt: raw.creation_ts == null ? null : raw.creation_ts * 1000,
    bridgeId: raw.appservice_id || null,
  };
}
