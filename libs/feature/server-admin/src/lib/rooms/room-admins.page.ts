import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  linkedSignal,
  untracked,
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
import { RoomPersonTextComponent } from './room-person-text.component';
import { RoomPersonComponent } from './room-person.component';
import { injectRoomAddress } from './room-state';

/**
 * How long the status is empty before its text comes. A screen reader can miss text that arrives
 * together with its region.
 */
const ANNOUNCE_DELAY_MS = 100;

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
    RoomPersonTextComponent,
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
    effect((onCleanup) => {
      this.store.open(this.address());
      // Taken at once, so that it can't turn up on a later visit.
      const made = untracked(() => this.store.takeMade());
      if (made === null) return;
      const timer = setTimeout(() => this.made.set(made), ANNOUNCE_DELAY_MS);
      onCleanup(() => clearTimeout(timer));
    });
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
  }

  private openChooser(): void {
    const roomId = this.address()?.roomId;
    if (roomId !== undefined) {
      this.nav.openItem('rooms', encodeRoomSegment(roomId), 'admins', 'add');
    }
  }
}
