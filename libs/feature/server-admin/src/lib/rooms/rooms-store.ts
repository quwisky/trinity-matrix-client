import { Injectable, inject } from '@angular/core';
import {
  ServerAdminRoomsService,
  type AdminRoomSummary,
} from '@trinity/data-access/server-admin';
import { SearchedList } from '../shared/searched-list';

/**
 * The rooms the acting account's server knows, and what they are searched by. Provided by
 * ServerAdminPage, so all of it outlives the page of a room and ends with the area.
 */
@Injectable()
export class RoomsStore {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly searched = new SearchedList<AdminRoomSummary>({
    operation: 'load server rooms',
    fallbackKey: 'serverAdmin.rooms.loadFailed',
    fetch: (accountId, query) => this.rooms.rooms(accountId, query),
    key: ({ roomId }) => roomId,
  });

  readonly search = this.searched.search;
  readonly list = this.searched.list;
  readonly failure = this.searched.failure;
  readonly isSettled = this.searched.isSettled;
}
