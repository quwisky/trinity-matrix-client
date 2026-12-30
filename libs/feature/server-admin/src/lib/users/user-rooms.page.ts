import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  EmptyStateComponent,
  TrnBadge,
} from '@trinity/components/generic-content';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { roomLabel } from '../rooms/room-text';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { UserRoomsStore } from './user-rooms-store';
import { injectUserAddress } from './user-state';

/** The rooms a user is in. */
@Component({
  selector: 'trn-server-admin-user-rooms',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './user-rooms.page.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    EmptyStateComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnBadge,
  ],
})
export class UserRoomsPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();

  protected readonly store = inject(UserRoomsStore);
  /** Whatever may take rows away together with the focus on them. */
  protected readonly focusable = {
    items: this.store.rooms,
    loading: this.store.list.loading,
  };

  protected readonly encodeRoomSegment = encodeRoomSegment;
  protected readonly roomLabel = roomLabel;

  constructor() {
    const address = injectUserAddress();
    effect(() => this.store.open(address()));
    effect(() => {
      const text = this.translate();
      this.nav.itemTitle.set(
        this.store.isLoaded() ? text('serverAdmin.user.rooms') : null,
      );
    });
  }
}
