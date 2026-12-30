import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  PAGE_SIZE,
  ServerAdminRoomsService,
  type AdminPage,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import { NEVER, Observable, catchError, map, of, throwError } from 'rxjs';
import { AddressedItem } from '../shared/addressed-item';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList } from '../shared/paged-list';
import { isNotFound } from '../shared/server-admin-failure';
import { isSameRoom, type RoomAddress } from './room-state';
import { roomLabel } from './room-text';

/**
 * Who is in the room last opened. The server sends every ID at once; the list shows them in parts.
 * Provided by ServerAdminPage, so it outlives the page of a member. The room's own page ends it.
 */
@Injectable()
export class RoomMembersStore {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly requests = new AdminListRequests(
    'load the members of a room',
    'serverAdmin.room.membersFailed',
  );
  private readonly address = signal<RoomAddress | null>(null, {
    equal: isSameRoom,
  });
  /** Only for the name, which the members don't wait for, and to learn that the room is gone. */
  private readonly room = new AddressedItem<RoomAddress, AdminRoom>({
    address: this.address,
    read: ({ accountId, roomId }) => this.rooms.room(accountId, roomId),
    name: "room's name",
    fallbackKey: 'serverAdmin.room.loadFailed',
  });
  /** Null until the server answered. */
  private readonly members = signal<readonly string[] | 'not-found' | null>(
    null,
  );

  readonly list = new PagedList<string>(
    (from) => (from === null ? this.load() : of(this.pageFrom(Number(from)))),
    (userId) => userId,
  );
  readonly isNotFound = computed(
    () =>
      this.members() === 'not-found' || this.room.view().kind === 'not-found',
  );
  readonly isLoaded = computed(
    () => this.members() !== null && !this.isNotFound(),
  );
  readonly userIds = computed(() =>
    this.isNotFound() ? [] : this.list.items(),
  );
  /** The room's name, or its ID while the name is not known. */
  readonly roomName = computed(() => {
    const room = this.room.view();
    return room.kind === 'loaded' ? roomLabel(room) : this.address()?.roomId;
  });
  readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );

  constructor() {
    effect(() => {
      this.requests.adminId();
      this.address();
      untracked(() => this.list.reload());
    });
  }

  /** Reads the members, unless they are those the list already has. */
  open(address: RoomAddress | null): void {
    this.address.set(address);
  }

  forget(): void {
    this.address.set(null);
  }

  /** Drop somebody whose account was deactivated, which takes them out of every room. */
  remove(userId: string): void {
    this.members.update((members) =>
      members === null || members === 'not-found'
        ? members
        : members.filter((member) => member !== userId),
    );
    this.list.remove(userId);
  }

  private load(): Observable<AdminPage<string>> {
    this.members.set(null);
    const address = this.address();
    return this.requests.load((accountId) => {
      // The acting account can change while the page of a member is open.
      if (address?.accountId !== accountId) return NEVER;
      if (this.room.view().kind === 'failed') this.room.load();
      return this.rooms.members(accountId, address.roomId).pipe(
        catchError((error: unknown) =>
          isNotFound(error)
            ? of('not-found' as const)
            : throwError(() => error),
        ),
        map((members) => {
          this.members.set(members);
          return this.pageFrom(0);
        }),
      );
    });
  }

  private pageFrom(start: number): AdminPage<string> {
    const members = this.members();
    if (members === null || members === 'not-found') {
      return { items: [], next: null };
    }
    const end = start + PAGE_SIZE;
    return {
      items: members.slice(start, end),
      next: end < members.length ? String(end) : null,
    };
  }
}
