import {
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import {
  ServerAdminRoomAdminsService,
  type AdminPage,
  type RoomAdmins,
  type RoomPerson,
} from '@trinity/data-access/server-admin';
import {
  NEVER,
  Observable,
  catchError,
  filter,
  map,
  of,
  tap,
  throwError,
} from 'rxjs';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList, pageOf } from '../shared/paged-list';
import { isNotFound } from '../shared/server-admin-failure';
import { isSameRoom, type RoomAddress } from './room-state';
import { roomLabel } from './room-text';

/**
 * The admins of the room last opened, and who can be made one. One request reads both; the lists
 * show them in parts. Provided by ServerAdminPage, so it outlives the page of a person. The room's
 * own page ends it, and so does a deactivation.
 */
@Injectable()
export class RoomAdminsStore {
  private readonly service = inject(ServerAdminRoomAdminsService);
  private readonly requests = new AdminListRequests(
    'load the admins of a room',
    'serverAdmin.room.admins.loadFailed',
  );
  private readonly address = signal<RoomAddress | null>(null, {
    equal: isSameRoom,
  });
  /** Null until the server answered, and after a failure. */
  private readonly reading = this.perRoom<RoomAdmins | 'not-found' | null>(
    null,
  );
  private readonly room = computed(() => {
    const reading = this.reading();
    return reading === 'not-found' ? null : reading;
  });
  private readonly made = this.perRoom<string | null>(null);
  /** Whether the first page of the admins has to come from the server. */
  private isOutdated = true;

  /** Narrows the candidates by name or ID, without a request. */
  readonly search = this.perRoom('');
  private readonly matching = computed(() => {
    const text = this.search().trim().toLowerCase();
    return this.room()?.candidates.filter(({ displayName, userId }) =>
      [displayName ?? '', userId].some((value) =>
        value.toLowerCase().includes(text),
      ),
    );
  });

  readonly admins = new PagedList<RoomPerson>(
    (from) =>
      from === null && this.isOutdated
        ? this.load()
        : of(pageOf(this.room()?.admins ?? [], from)),
    ({ userId }) => userId,
  );
  /** Loading for as long as nothing was read; whether that failed is known of `admins` only. */
  readonly candidates = new PagedList<RoomPerson>(
    (from) => {
      const matching = this.matching();
      return matching ? of(pageOf(matching, from)) : NEVER;
    },
    ({ userId }) => userId,
  );
  /** Whether there is anybody to choose, whatever the search. */
  readonly hasCandidates = computed(() => !!this.room()?.candidates.length);
  /** Null until loaded. */
  readonly handover = computed(() => this.room()?.handover ?? null);
  /** The room's name, or its ID until loaded. */
  readonly roomName = computed(() => {
    const room = this.room();
    return room ? roomLabel(room) : this.address()?.roomId;
  });
  readonly isLoaded = computed(() => this.room() !== null);
  readonly isNotFound = computed(() => this.reading() === 'not-found');
  readonly failure = computed(() =>
    this.requests.failureText(this.admins.error()),
  );

  constructor() {
    effect(() => {
      this.requests.adminId();
      this.address();
      untracked(() => this.reload());
    });
    effect(() => {
      const keepItems = this.matching() !== undefined;
      untracked(() => this.candidates.reload({ keepItems }));
    });
  }

  /** Reads the admins, unless it already has those of this room. */
  open(address: RoomAddress | null): void {
    // Read, so that the effect of an open page runs again when the store forgets under it.
    this.address();
    this.address.set(address);
  }

  forget(): void {
    this.address.set(null);
  }

  /** Keeps what it has until the answer. */
  reload(): void {
    this.isOutdated = true;
    this.admins.reload({ keepItems: this.isLoaded() });
  }

  /** Reads the admins of a room again, unless another one is open by now. */
  reloadRoom(address: RoomAddress): void {
    if (this.isOpen(address)) this.reload();
  }

  /** Take over a newer reading, unless another room is open by now. */
  accept(address: RoomAddress, admins: RoomAdmins): void {
    if (!this.isOpen(address)) return;
    this.isOutdated = false;
    this.reading.set(admins);
    this.made.set(null);
    this.admins.reload({ keepItems: true });
  }

  /** Keeps who became an admin for `takeMade`, unless another room is open by now. */
  announce(address: RoomAddress, name: string): void {
    if (this.isOpen(address)) this.made.set(name);
  }

  /** Drops a search that did its work, unless the text or the room is another one by now. */
  clearSearch(address: RoomAddress, text: string): void {
    if (this.isOpen(address) && this.search() === text) this.search.set('');
  }

  /** Who was made an admin since the last call; then null. */
  takeMade(): string | null {
    const made = this.made();
    this.made.set(null);
    return made;
  }

  private isOpen(address: RoomAddress | null): boolean {
    return isSameRoom(address, this.address());
  }

  /** State that starts over with another room. */
  private perRoom<T>(initial: T): WritableSignal<T> {
    return linkedSignal({ source: this.address, computation: () => initial });
  }

  private load(): Observable<AdminPage<RoomPerson>> {
    const address = this.address();
    return this.requests.load((accountId) => {
      // The acting account can change while the page of a person is open.
      if (address?.accountId !== accountId) return NEVER;
      return this.service.admins(accountId, address.roomId).pipe(
        catchError((error: unknown) =>
          isNotFound(error)
            ? of('not-found' as const)
            : throwError(() => error),
        ),
        // Another room can be open already, with its own request about to start.
        filter(() => this.isOpen(address)),
        tap({
          next: (reading) => {
            this.isOutdated = false;
            this.reading.set(reading);
          },
          error: () => this.reading.set(null),
        }),
        map(() => pageOf(this.room()?.admins ?? [], null)),
      );
    });
  }
}
