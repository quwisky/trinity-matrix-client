import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { RoomMembersStore } from './room-members-store';
import { RoomPersonComponent } from './room-person.component';
import { injectRoomAddress } from './room-state';

/** Who is in a room. */
@Component({
  selector: 'trn-server-admin-room-members',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-members.page.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    EmptyStateComponent,
    KeepListFocusDirective,
    RoomPersonComponent,
    TranslocoDirective,
  ],
})
export class RoomMembersPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();

  protected readonly store = inject(RoomMembersStore);
  /** Whatever may take rows away together with the focus on them. */
  protected readonly focusable = {
    items: this.store.userIds,
    loading: this.store.list.loading,
  };

  protected readonly encodeRoomSegment = encodeRoomSegment;
  protected readonly serverNameOfUserId = serverNameOfUserId;

  constructor() {
    const address = injectRoomAddress();
    effect(() => this.store.open(address()));
    effect(() => {
      const text = this.translate();
      this.nav.itemTitle.set(
        this.store.isLoaded() ? text('serverAdmin.room.members') : null,
      );
    });
  }

  /** Whether the acting account's server has a page for this member. */
  protected isLocal(userId: string): boolean {
    const server = serverNameOfUserId(this.nav.accountId() ?? '');
    return userId.startsWith('@') && serverNameOfUserId(userId) === server;
  }
}
