import { Injectable, computed, inject, type Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminRoomsService,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import {
  decodeRoomSegment,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import { catchError, forkJoin, of, type Observable } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AddressedItem } from '../shared/addressed-item';
import type { AcceptedChange } from '../shared/left-changes';
import { isUnsupported } from '../shared/server-admin-failure';

/** Which room the address names, and the account it is read as. */
export interface RoomAddress {
  readonly accountId: string;
  readonly roomId: string;
}

export function isSameRoom(
  a: RoomAddress | null,
  b: RoomAddress | null,
): boolean {
  return a?.accountId === b?.accountId && a?.roomId === b?.roomId;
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
    { equal: isSameRoom },
  );
}

interface ShownRoom {
  readonly room: AdminRoom;
  /** The ID of a deletion of the room that is under way. */
  readonly deleteId: string | null;
}

/** The room the address names. Provided by each page that shows it. */
@Injectable()
export class RoomState {
  protected readonly rooms = inject(ServerAdminRoomsService);

  readonly address = injectRoomAddress();
  private readonly item = new AddressedItem<RoomAddress, ShownRoom>({
    address: this.address,
    read: (address) =>
      forkJoin({
        room: this.rooms.room(address.accountId, address.roomId),
        deleteId: this.findDeletion(address),
      }),
    name: 'server room',
    fallbackKey: 'serverAdmin.room.loadFailed',
    changeable: {
      idOf: ({ roomId }) => roomId,
      apply: (shown, { room }) => ({
        ...shown,
        room: { ...shown.room, ...room },
      }),
    },
  });
  readonly loading = this.item.loading;
  readonly view = this.item.view;

  load(): void {
    this.item.load();
  }

  /** Read the room again after a change; see {@link AddressedItem.reload}. */
  reload(change: AcceptedChange | null): Observable<unknown> {
    return this.item.reload(change);
  }

  /** Must not fail. */
  protected findDeletion(_address: RoomAddress): Observable<string | null> {
    return of(null);
  }
}

/** A {@link RoomState} that also looks for a deletion under way: one more request. */
@Injectable()
export class DeletableRoomState extends RoomState {
  protected override findDeletion({
    accountId,
    roomId,
  }: RoomAddress): Observable<string | null> {
    return this.rooms.runningDeletion(accountId, roomId).pipe(
      catchError((error: unknown) => {
        if (!isUnsupported(error)) {
          reportMatrixRequestFailure('look for a room deletion', error);
        }
        return of(null);
      }),
    );
  }
}
