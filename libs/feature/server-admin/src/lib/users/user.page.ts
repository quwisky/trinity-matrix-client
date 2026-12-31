import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import type { AdminDevice, AdminUser } from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { encodeRoomSegment } from '@trinity/util/matrix';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { actingOffer } from '../shared/acting-offer';
import { AdminAction } from '../shared/admin-action';
import { AdminSwitchRowComponent } from '../shared/admin-switch-row.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { SuspendAction } from '../shared/suspend-action';
import { RemovalStatusComponent } from './removal-status.component';
import { RemoveContentAction } from './remove-content-action';
import { UserAccountComponent, managementOf } from './user-account.component';
import { UserActions, type UserTarget } from './user-actions';
import { UserDevicesComponent } from './user-devices.component';
import { UserRoomsStore } from './user-rooms-store';
import { UserState } from './user-state';

/** One user of the acting account's server, their devices, and what an admin can do. */
@Component({
  selector: 'trn-server-admin-user',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './user.page.html',
  providers: [UserState],
  imports: [
    AdminSwitchRowComponent,
    EmptyStateComponent,
    KeepListFocusDirective,
    RemovalStatusComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    UserAccountComponent,
    UserDevicesComponent,
  ],
})
export class UserPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly offer = actingOffer();
  protected readonly state = inject(UserState);
  protected readonly action = new AdminAction(this.state.address);
  protected readonly removal = new RemoveContentAction(this.action, this.state);
  private readonly suspension = new SuspendAction(this.action);
  protected readonly actions = new UserActions(this.action, this.state);

  private readonly loaded = computed(() => {
    const view = this.state.view();
    return view.kind === 'loaded' ? view : null;
  });
  private readonly devices = computed(() => this.loaded()?.devices ?? []);
  /** Whatever may take a control away together with the focus on it. */
  protected readonly focusable = {
    items: computed(() => [
      { view: this.state.view(), management: this.management() },
    ]),
    loading: this.action.busy,
  };

  /** Deactivating takes a user out of every room, which can take the server a while. */
  protected readonly hasRooms = computed(() => {
    const shown = this.loaded();
    return shown !== null && !shown.user.deactivated && shown.rooms !== 0;
  });
  /** Whether the page of rooms was just left, and so its row takes focus. */
  protected readonly isReturnedFromRooms = computed(
    () => this.nav.returnedFrom() === `${this.nav.path()}/rooms`,
  );
  protected readonly isOwn = computed(
    () => this.loaded()?.user.userId === this.nav.accountId(),
  );
  /** The user shown; null for the admin's own account. */
  protected readonly otherUser = computed<UserTarget | null>(() => {
    const address = this.state.address();
    const user = this.loaded()?.user;
    return address && user && !this.isOwn()
      ? { accountId: address.accountId, user }
      : null;
  });
  /** Whose account can be changed: as `otherUser`, but null for a deactivated one. */
  protected readonly target = computed<UserTarget | null>(() => {
    const target = this.otherUser();
    return target?.user.deactivated ? null : target;
  });
  /** Whether the account can be locked, given a password or deactivated. */
  protected readonly management = computed(() =>
    managementOf(this.offer(), this.loaded()?.user),
  );
  protected readonly canLock = computed(
    () => this.management() === 'available',
  );
  protected readonly times = computed(() => {
    const text = this.translate();
    const createdAt = this.loaded()?.user.createdAt ?? null;
    const lastSeenAt =
      this.devices().find((device) => device.lastSeenAt !== null)?.lastSeenAt ??
      null;
    return [
      createdAt === null
        ? null
        : text('serverAdmin.user.joined', {
            date: this.format.dateOnly(createdAt),
          }),
      lastSeenAt === null
        ? null
        : text('serverAdmin.user.lastSeen', {
            time: this.format.dateTime(lastSeenAt),
          }),
    ]
      .filter(Boolean)
      .join(' · ');
  });

  constructor() {
    // Rooms opened from here are read anew.
    inject(UserRoomsStore).forget();
    effect(() => {
      const user = this.loaded()?.user;
      this.nav.itemTitle.set(user ? (user.displayName ?? user.userId) : null);
      this.nav.itemIdentity.set(
        user
          ? {
              id: user.userId,
              avatarMxc: user.avatarMxc,
              badges: this.badgesOf(user),
            }
          : null,
      );
    });
  }

  protected openRooms(): void {
    const userId = this.loaded()?.user.userId;
    if (userId !== undefined) {
      this.nav.openItem('users', encodeRoomSegment(userId), 'rooms');
    }
  }

  protected setSuspended(suspended: boolean): void {
    const target = this.target();
    if (target) {
      this.suspension.run({
        ...target,
        suspended,
        reload: (change) => this.state.reload(change),
      });
    }
  }

  protected setLocked(locked: boolean): void {
    const target = this.target();
    if (target) this.actions.setLocked(target, locked);
  }

  protected signOutDevice(device: AdminDevice): void {
    const target = this.target();
    if (target) this.actions.signOutDevice(target, device);
  }

  protected signOutDevices(): void {
    const target = this.target();
    if (target) this.actions.signOutDevices(target, this.devices());
  }

  protected tryAgain(): void {
    const target = this.otherUser();
    if (target) this.actions.askWhatIsOffered(target);
  }

  protected resetPassword(): void {
    const target = this.target();
    if (target) this.actions.resetPassword(target);
  }

  protected reactivate(): void {
    const target = this.otherUser();
    if (target) this.actions.reactivate(target);
  }

  protected removeContent(): void {
    const target = this.otherUser();
    if (target) this.removal.run(target, this.canLock());
  }

  protected deactivate(): void {
    const target = this.target();
    if (target) this.actions.deactivate(target);
  }

  private badgesOf(user: AdminUser): NonNullable<ItemIdentity['badges']> {
    const text = this.translate();
    return [
      ...(user.admin ? [{ text: text('serverAdmin.users.admin') }] : []),
      ...(user.suspended
        ? [
            {
              text: text('serverAdmin.suspension.label'),
              variant: 'warning' as const,
            },
          ]
        : []),
      ...(user.locked
        ? [
            {
              text: text('serverAdmin.users.locked'),
              variant: 'danger' as const,
            },
          ]
        : []),
      ...(user.deactivated
        ? [{ text: text('serverAdmin.users.deactivated') }]
        : []),
      ...(user.bridgeId !== null
        ? [{ text: text('serverAdmin.user.bridge') }]
        : []),
    ];
  }
}
