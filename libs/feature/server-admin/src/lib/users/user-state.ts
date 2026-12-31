import { Injectable, computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminUserContentService,
  ServerAdminUsersService,
  type AdminDevice,
  type AdminUser,
  type KnownRemoval,
} from '@trinity/data-access/server-admin';
import {
  decodeUserSegment,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import { Observable, catchError, forkJoin, map, of, tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomAdminsStore } from '../rooms/room-admins-store';
import { RoomMembersStore } from '../rooms/room-members-store';
import { AddressedItem } from '../shared/addressed-item';
import type { AcceptedChange } from '../shared/left-changes';
import { isNotFound, isUnsupported } from '../shared/server-admin-failure';
import { UsersStore } from './users-store';

/** Which user the address names, and the account they are read as. */
export interface UserAddress {
  readonly accountId: string;
  readonly userId: string;
}

export function isSameUser(
  a: UserAddress | null,
  b: UserAddress | null,
): boolean {
  return a?.accountId === b?.accountId && a?.userId === b?.userId;
}

/** The user in the address of a page; a new object only for another user or account. */
export function injectUserAddress(): Signal<UserAddress | null> {
  const { accountId } = inject(ServerAdminNavigation);
  const params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });
  return computed(
    () => {
      const acting = accountId();
      const userId = decodeUserSegment(params().get('user') ?? '');
      return acting === null || userId === null
        ? null
        : { accountId: acting, userId };
    },
    { equal: isSameUser },
  );
}

interface ShownUser {
  readonly user: AdminUser;
  /** Newest first; null when they could not load. */
  readonly devices: readonly AdminDevice[] | null;
  /** How many rooms they are in; null when that could not be read. */
  readonly rooms: number | null;
  /** The latest removal of their messages; null when the server knows none or doesn't say. */
  readonly removal: KnownRemoval | null;
}

/** The user the address names. Provided by UserPage. */
@Injectable()
export class UserState {
  private readonly users = inject(ServerAdminUsersService);
  private readonly content = inject(ServerAdminUserContentService);
  private readonly store = inject(UsersStore);
  private readonly members = inject(RoomMembersStore);
  private readonly admins = inject(RoomAdminsStore);

  readonly address = injectUserAddress();
  private readonly item = new AddressedItem<UserAddress, ShownUser>({
    address: this.address,
    read: ({ accountId, userId }) =>
      forkJoin({
        user: this.users.user(accountId, userId).pipe(
          tap((user) => {
            this.store.refresh(accountId, user);
            if (user.deactivated) {
              this.members.remove(userId);
              this.admins.forget();
            }
          }),
        ),
        devices: nullOnFailure(
          this.users.devices(accountId, userId),
          "load a user's devices",
        ),
        rooms: nullOnFailure(
          this.users
            .joinedRooms(accountId, userId)
            .pipe(map(({ length }) => length)),
          "count a user's rooms",
        ),
        removal: this.findRemoval(accountId, userId),
      }),
    name: 'server user',
    fallbackKey: 'serverAdmin.user.loadFailed',
    changeable: { idOf: ({ userId }) => userId, apply: changed },
  });
  readonly loading = this.item.loading;
  readonly view = this.item.view;

  load(): void {
    this.item.load();
  }

  /** Read the user again after a change; see {@link AddressedItem.reload}. */
  reload(change: AcceptedChange | null): Observable<unknown> {
    return this.item.reload(change);
  }

  /** Never fails, and never asks about the admin's own account, whose messages stay. */
  private findRemoval(
    accountId: string,
    userId: string,
  ): Observable<KnownRemoval | null> {
    if (userId === accountId) return of(null);
    return this.content.latestMessageRemoval(accountId, userId).pipe(
      catchError((error: unknown) => {
        if (!isUnsupported(error)) {
          reportMatrixRequestFailure('look for a removal of messages', error);
        }
        return of(null);
      }),
    );
  }
}

/** Never fails: the user is worth showing without the answer. */
function nullOnFailure<T>(
  request: Observable<T>,
  operation: string,
): Observable<T | null> {
  return request.pipe(
    catchError((error: unknown) => {
      if (!isNotFound(error)) reportMatrixRequestFailure(operation, error);
      return of(null);
    }),
  );
}

function changed(
  shown: ShownUser,
  { user: change, isSignedOut }: AcceptedChange,
): ShownUser {
  const user = { ...shown.user, ...change };
  // Deactivating signs out every device.
  if (user.deactivated) return { ...shown, user, devices: [] };
  const isKept = (device: AdminDevice) => !isSignedOut?.(device);
  return {
    ...shown,
    user,
    devices: shown.devices?.filter(isKept) ?? null,
  };
}
