import { Injectable, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminUsersService,
  type AdminDevice,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import {
  decodeUserSegment,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import { Observable, catchError, forkJoin, of, tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { RoomMembersStore } from '../rooms/room-members-store';
import { AddressedItem } from '../shared/addressed-item';
import type { AcceptedChange } from '../shared/left-changes';
import { isNotFound } from '../shared/server-admin-failure';
import { UsersStore } from './users-store';

/** Which user the address names, and the account they are read as. */
interface UserAddress {
  readonly accountId: string;
  readonly userId: string;
}

interface ShownUser {
  readonly user: AdminUser;
  /** Newest first; null when they could not load. */
  readonly devices: readonly AdminDevice[] | null;
}

/** The user the address names. Provided by UserPage. */
@Injectable()
export class UserState {
  private readonly users = inject(ServerAdminUsersService);
  private readonly store = inject(UsersStore);
  private readonly members = inject(RoomMembersStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });

  readonly address = computed<UserAddress | null>(
    () => {
      const accountId = this.nav.accountId();
      const userId = decodeUserSegment(this.params().get('user') ?? '');
      return accountId === null || userId === null
        ? null
        : { accountId, userId };
    },
    {
      equal: (a, b) => a?.accountId === b?.accountId && a?.userId === b?.userId,
    },
  );
  private readonly item = new AddressedItem<UserAddress, ShownUser>({
    address: this.address,
    read: ({ accountId, userId }) =>
      forkJoin({
        user: this.users.user(accountId, userId).pipe(
          tap((user) => {
            this.store.refresh(accountId, user);
            if (user.deactivated) this.members.remove(userId);
          }),
        ),
        devices: this.readDevices(accountId, userId),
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

  /** Never fails: the user is worth showing without them. */
  private readDevices(
    accountId: string,
    userId: string,
  ): Observable<readonly AdminDevice[] | null> {
    return this.users.devices(accountId, userId).pipe(
      catchError((error: unknown) => {
        if (!isNotFound(error)) {
          reportMatrixRequestFailure("load a user's devices", error);
        }
        return of(null);
      }),
    );
  }
}

function changed(
  shown: ShownUser,
  { user: change, isSignedOut }: AcceptedChange,
): ShownUser {
  const user = { ...shown.user, ...change };
  // Deactivating signs out every device.
  if (user.deactivated) return { user, devices: [] };
  const isKept = (device: AdminDevice) => !isSignedOut?.(device);
  return { user, devices: shown.devices?.filter(isKept) ?? null };
}
