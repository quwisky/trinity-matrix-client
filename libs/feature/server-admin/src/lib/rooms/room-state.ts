import { Injectable, computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminRoomsService,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import { decodeRoomSegment } from '@trinity/util/matrix';
import { map, type Observable } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AddressedItem } from '../shared/addressed-item';

/** Which room the address names, and the account it is read as. */
export interface RoomAddress {
  readonly accountId: string;
  readonly roomId: string;
}

/** The room in the address of a page; a new object only for another room or account. */
export function injectRoomAddress(): Signal<RoomAddress | null> {
  const { accountId } = inject(ServerAdminNavigation);
  const params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });
  return computed(
    () => {
      const acting = accountId();
      const roomId = decodeRoomSegment(params().get('room') ?? '');
      return acting === null || roomId === null
        ? null
        : { accountId: acting, roomId };
    },
    {
      equal: (a, b) => a?.accountId === b?.accountId && a?.roomId === b?.roomId,
    },
  );
}

/** The room the address names. Provided by each page that shows it. */
@Injectable()
export class RoomState {
  private readonly rooms = inject(ServerAdminRoomsService);

  readonly address = injectRoomAddress();
  private readonly item = new AddressedItem({
    address: this.address,
    read: ({ accountId, roomId }) =>
      this.rooms.room(accountId, roomId).pipe(map((room) => ({ room }))),
    operation: 'load a server room',
    fallbackKey: 'serverAdmin.room.loadFailed',
  });
  readonly loading = this.item.loading;
  readonly view = this.item.view;

  load(): void {
    this.item.load();
  }

  /** Read the room again after the server accepted `change`; see {@link AddressedItem.reload}. */
  reload(change: Partial<AdminRoom>): Observable<unknown> {
    return this.item.reload('reload a server room', ({ room }) => ({
      room: { ...room, ...change },
    }));
  }
}
