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
import {
  TrnAlertService,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { ServerAdminRoomsService } from '@trinity/data-access/server-admin';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminAction } from '../shared/admin-action';
import { AdminSwitchRowComponent } from '../shared/admin-switch-row.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { DeleteRoomAction } from './delete-room-action';
import { RoomAdminsStore } from './room-admins-store';
import { RoomMembersStore } from './room-members-store';
import { DeletableRoomState, RoomState } from './room-state';
import { RoomStatusComponent } from './room-status.component';
import { roomAccess, roomEncryption, roomLabel } from './room-text';

/** The pages that belong to the room. */
type RoomSubpage = 'members' | 'admins' | 'details';

/** One room the acting account's server knows, and what an admin can do about it. */
@Component({
  selector: 'trn-server-admin-room',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room.page.html',
  providers: [{ provide: RoomState, useClass: DeletableRoomState }],
  imports: [
    AdminSwitchRowComponent,
    KeepListFocusDirective,
    RoomStatusComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class RoomPage {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly alert = inject(TrnAlertService);
  private readonly translate = serverAdminTranslator();

  protected readonly state = inject(RoomState);
  protected readonly action = new AdminAction(this.state.address);
  protected readonly deletion = new DeleteRoomAction(this.action, this.state);

  private readonly room = computed(() => {
    const view = this.state.view();
    return view.kind === 'loaded' ? view.room : null;
  });
  protected readonly busy = computed(
    () => this.action.busy() || this.state.loading(),
  );
  /** Whatever may take rows away together with the focus on them. */
  protected readonly focusable = {
    items: computed(() => [this.state.view(), this.deletion.progress()]),
    loading: this.busy,
  };
  /** The acting account's server. */
  protected readonly server = computed(() =>
    serverNameOfUserId(this.nav.accountId() ?? ''),
  );
  protected readonly summary = computed(() => {
    const room = this.room();
    if (room === null) return '';
    const text = this.translate();
    const { creator } = room;
    return [
      roomAccess(text, room),
      roomEncryption(text, room),
      creator === null ? null : text('serverAdmin.room.createdBy', { creator }),
    ]
      .filter(Boolean)
      .join(' · ');
  });

  constructor() {
    // Members and admins opened from here are read anew.
    inject(RoomMembersStore).forget();
    inject(RoomAdminsStore).forget();
    effect(() => {
      const room = this.room();
      this.nav.itemTitle.set(room && roomLabel(room));
      this.nav.itemIdentity.set(
        room && {
          id: room.roomId,
          // Without a name the address is the title.
          detail: (room.name === null ? null : room.alias) ?? room.roomId,
          avatarMxc: room.avatarMxc,
          shape: 'place',
        },
      );
    });
  }

  protected open(page: RoomSubpage): void {
    const roomId = this.room()?.roomId;
    if (roomId !== undefined) {
      this.nav.openItem('rooms', encodeRoomSegment(roomId), page);
    }
  }

  /** Whether `page` was just left, and so its row takes focus. */
  protected isReturnedFrom(page: RoomSubpage): boolean {
    return this.nav.returnedFrom() === `${this.nav.path()}/${page}`;
  }

  protected deleteRoom(): void {
    const address = this.state.address();
    const room = this.room();
    const server = this.server();
    if (address && room && server) this.deletion.run(address, room, server);
  }

  protected setBlocked(blocked: boolean): void {
    const address = this.state.address();
    const room = this.room();
    if (address === null || room === null) return;
    const { accountId, roomId } = address;
    const text = this.translate();
    const question = `serverAdmin.question.${blocked ? 'blockRoom' : 'unblockRoom'}`;
    const name = roomLabel(room);
    const message = text(`${question}.message`, { server: this.server() });
    this.action.run({
      operation: 'change a room block',
      subject: roomId,
      confirm$: (left$) =>
        this.alert.confirm$({
          header: text(`${question}.title`, { name }),
          // Anyone can give a room the name of another.
          message:
            name === roomId
              ? message
              : `${text('serverAdmin.question.roomId', { roomId })}\n\n${message}`,
          confirmText: text(`${question}.confirm`),
          closeWhen: left$,
        }),
      // The list of rooms does not show a block, so its row needs no update.
      request: () => this.rooms.setBlocked(accountId, roomId, blocked),
      done: () => this.deletion.blockChanged(),
      change: () => ({ room: { blocked } }),
      reload: (change) => this.state.reload(change),
      fallback: text('serverAdmin.room.blockFailed'),
      uncertain: text('serverAdmin.room.blockUncertain'),
    });
  }
}
