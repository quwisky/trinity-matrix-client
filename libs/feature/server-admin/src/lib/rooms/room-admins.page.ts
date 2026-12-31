import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  effect,
  inject,
  linkedSignal,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  EmptyStateComponent,
  TrnBadge,
} from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { HandoverNoteComponent } from './handover-note.component';
import { RoomAdminsStore } from './room-admins-store';
import { RoomPersonComponent } from './room-person.component';
import { injectRoomAddress } from './room-state';

/** Who the admins of a room are. */
@Component({
  selector: 'trn-server-admin-room-admins',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-admins.page.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    EmptyStateComponent,
    HandoverNoteComponent,
    KeepListFocusDirective,
    RoomPersonComponent,
    TranslocoDirective,
    TrnBadge,
  ],
})
export class RoomAdminsPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly address = injectRoomAddress();

  protected readonly store = inject(RoomAdminsStore);
  /** Who was just made an admin; not said about another room. */
  protected readonly made = linkedSignal<string | null>(() => {
    this.address();
    return null;
  });

  protected readonly encodeRoomSegment = encodeRoomSegment;
  protected readonly serverNameOfUserId = serverNameOfUserId;

  constructor() {
    effect(() => this.store.open(this.address()));
    effect(() => {
      // Read because the title and the button start over with the path.
      this.nav.path();
      const text = this.translate();
      this.nav.itemTitle.set(
        this.store.isLoaded() ? text('serverAdmin.room.admins.title') : null,
      );
      this.nav.headingAction.set(
        this.store.handover()?.kind === 'possible'
          ? {
              text: text('serverAdmin.room.admins.add'),
              icon: 'user-plus',
              testId: 'server-admin-room-admins-add',
              run: () => this.openChooser(),
            }
          : null,
      );
    });
    // A screen reader doesn't always read out a status that is new together with its text.
    afterNextRender(() => this.made.set(this.store.takeMade()));
  }

  private openChooser(): void {
    const roomId = this.address()?.roomId;
    if (roomId !== undefined) {
      this.nav.openItem('rooms', encodeRoomSegment(roomId), 'admins', 'add');
    }
  }
}
