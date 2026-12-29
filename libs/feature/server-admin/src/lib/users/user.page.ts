import { NgTemplateOutlet } from '@angular/common';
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
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { AdminAction } from '../shared/admin-action';
import { AdminSwitchRowComponent } from '../shared/admin-switch-row.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { SuspendAction } from '../shared/suspend-action';
import { UserActions, type UserTarget } from './user-actions';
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
    NgTemplateOutlet,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class UserPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();
  private readonly reload = (change?: Partial<AdminUser>) =>
    this.state.reload(change);

  protected readonly state = inject(UserState);
  protected readonly action = new AdminAction(this.state.address);
  private readonly suspension = new SuspendAction(this.action);
  private readonly actions = new UserActions(this.action, this.reload);

  private readonly loaded = computed(() => {
    const view = this.state.view();
    return view.kind === 'loaded' ? view : null;
  });
  private readonly devices = computed(() => this.loaded()?.devices ?? []);
  /** What a finished action may take away together with the focus on it. */
  protected readonly focusable = {
    items: this.devices,
    loading: this.action.busy,
  };

  protected readonly isOwn = computed(
    () => this.loaded()?.user.userId === this.nav.accountId(),
  );
  /** Null while there is nothing to act on: the admin's own account, or a deactivated one. */
  protected readonly target = computed<UserTarget | null>(() => {
    const address = this.state.address();
    const user = this.loaded()?.user;
    return address && user && !this.isOwn() && !user.deactivated
      ? { accountId: address.accountId, user }
      : null;
  });
  protected readonly times = computed(() => {
    const text = this.translate();
    const createdAt = this.loaded()?.user.createdAt ?? null;
    const lastSeen = this.devices()
      .map((device) => this.lastSeen(device))
      .find((seen) => seen !== null);
    return [
      createdAt === null
        ? null
        : text('serverAdmin.user.joined', {
            date: this.format.dateOnly(createdAt),
          }),
      lastSeen,
    ]
      .filter(Boolean)
      .join(' · ');
  });

  constructor() {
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

  protected setSuspended(suspended: boolean): void {
    const target = this.target();
    if (target) {
      this.suspension.run({ ...target, suspended, reload: this.reload });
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

  protected resetPassword(): void {
    const target = this.target();
    if (target) this.actions.resetPassword(target);
  }

  protected deactivate(): void {
    const target = this.target();
    if (target) this.actions.deactivate(target);
  }

  protected lastSeen({ lastSeenAt }: AdminDevice): string | null {
    return lastSeenAt === null
      ? null
      : this.translate()('serverAdmin.user.lastSeen', {
          time: this.format.dateTime(lastSeenAt),
        });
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
