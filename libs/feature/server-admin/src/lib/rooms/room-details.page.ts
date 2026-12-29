import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { TrnInsetGroup } from '@trinity/components/overlay';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { RoomState } from './room-state';
import { RoomStatusComponent } from './room-status.component';
import { roomAccess, roomEncryption, roomLabel } from './room-text';

/** What the acting account's server knows of a room that its own page has no place for. */
@Component({
  selector: 'trn-server-admin-room-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-details.page.html',
  providers: [RoomState],
  imports: [RoomStatusComponent, TrnInsetGroup],
})
export class RoomDetailsPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly state = inject(RoomState);
  private readonly translate = serverAdminTranslator();

  protected readonly room = computed(() => {
    const view = this.state.view();
    return view.kind === 'loaded' ? view.room : null;
  });
  protected readonly roomLabel = roomLabel;
  protected readonly details = computed(() => {
    const room = this.room();
    if (room === null) return [];
    const text = this.translate();
    const values = {
      id: room.roomId,
      creator: room.creator,
      version: room.version,
      access: roomAccess(text, room),
      encryption: roomEncryption(text, room),
    };
    return Object.entries(values).map(([key, value]) => ({
      key,
      label: text(`serverAdmin.room.detail.${key}`),
      value: value ?? text('serverAdmin.room.unknown'),
    }));
  });

  constructor() {
    effect(() => {
      const text = this.translate();
      this.nav.itemTitle.set(
        this.room() ? text('serverAdmin.room.details') : null,
      );
    });
  }
}
