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
import { Observable, catchError, forkJoin, of } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AddressedItem } from '../shared/addressed-item';
import { isNotFound } from '../shared/server-admin-failure';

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
        user: this.users.user(accountId, userId),
        devices: this.readDevices(accountId, userId),
      }),
    operation: 'load a server user',
    fallbackKey: 'serverAdmin.user.loadFailed',
  });
  readonly loading = this.item.loading;
  readonly view = this.item.view;

  load(): void {
    this.item.load();
  }

  /** Read the user again after the server accepted `change`; see {@link AddressedItem.reload}. */
  reload(change: Partial<AdminUser> = {}): Observable<unknown> {
    return this.item.reload('reload a server user', (shown) => {
      const user = { ...shown.user, ...change };
      // Deactivating signs out every device.
      return { user, devices: user.deactivated ? [] : shown.devices };
    });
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
