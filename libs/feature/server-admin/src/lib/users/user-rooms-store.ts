import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  ServerAdminRoomsService,
  ServerAdminUsersService,
  type AdminPage,
  type AdminRoomSummary,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import {
  describeMatrixRequestFailure,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import {
  NEVER,
  Observable,
  catchError,
  from,
  map,
  mergeMap,
  of,
  switchMap,
  tap,
  throwError,
  toArray,
} from 'rxjs';
import { AddressedItem } from '../shared/addressed-item';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList } from '../shared/paged-list';
import { isNotFound, isRefusal } from '../shared/server-admin-failure';
import { isSameUser, type UserAddress } from './user-state';

export interface UserRoom {
  readonly roomId: string;
  /** Null when the server would not describe the room. */
  readonly summary: AdminRoomSummary | null;
}

/** Each room of a page takes a request of its own. */
const ROOMS_PER_PAGE = 20;
const REQUESTS_AT_ONCE = 4;

/**
 * The rooms of the user last opened. The server sends every ID at once; the list describes them in
 * parts. Provided by ServerAdminPage, so it outlives the page of a room. The user's own page ends
 * it.
 */
@Injectable()
export class UserRoomsStore {
  private readonly users = inject(ServerAdminUsersService);
  private readonly roomDetails = inject(ServerAdminRoomsService);
  private readonly requests = new AdminListRequests(
    'load the rooms of a user',
    'serverAdmin.rooms.loadFailed',
  );
  private readonly address = signal<UserAddress | null>(null, {
    equal: isSameUser,
  });
  /** Only for the name, which the rooms don't wait for, and to learn that the user is gone. */
  private readonly user = new AddressedItem<UserAddress, AdminUser>({
    address: this.address,
    read: ({ accountId, userId }) => this.users.user(accountId, userId),
    name: "user's name",
    fallbackKey: 'serverAdmin.user.loadFailed',
  });
  /** Null until the server answered. */
  private readonly roomIds = signal<readonly string[] | 'not-found' | null>(
    null,
  );

  readonly list = new PagedList<UserRoom>(
    (start) => this.load(start),
    ({ roomId }) => roomId,
  );
  readonly isNotFound = computed(
    () =>
      this.roomIds() === 'not-found' || this.user.view().kind === 'not-found',
  );
  readonly isLoaded = computed(
    () => this.roomIds() !== null && !this.isNotFound(),
  );
  readonly rooms = computed(() => (this.isNotFound() ? [] : this.list.items()));
  readonly total = computed(() => this.knownIds().length);
  /** The user's name, or their ID while the name is not known. */
  readonly userName = computed(() => {
    const user = this.user.view();
    return user.kind === 'loaded'
      ? (user.displayName ?? user.userId)
      : this.address()?.userId;
  });
  readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );

  constructor() {
    effect(() => {
      this.requests.adminId();
      this.address();
      untracked(() => {
        this.roomIds.set(null);
        this.list.reload();
      });
    });
  }

  /** Reads the rooms, unless they are those the list already has. */
  open(address: UserAddress | null): void {
    this.address.set(address);
  }

  forget(): void {
    this.address.set(null);
  }

  /** Drop a room that is gone from the server of `accountId`. */
  remove(accountId: string, roomId: string): void {
    // Another account's list may be another server's.
    if (accountId !== this.address()?.accountId) return;
    this.roomIds.update((ids) =>
      ids === null || ids === 'not-found'
        ? ids
        : ids.filter((id) => id !== roomId),
    );
    this.list.remove(roomId);
  }

  private knownIds(): readonly string[] {
    const ids = this.roomIds();
    return ids === null || ids === 'not-found' ? [] : ids;
  }

  private load(start: string | null): Observable<AdminPage<UserRoom>> {
    const address = this.address();
    return this.requests.load((accountId) => {
      // The acting account can change while the page of a room is open.
      if (address?.accountId !== accountId) return NEVER;
      if (start !== null) return this.readPage(accountId, Number(start));
      if (this.user.view().kind === 'failed') this.user.load();
      return this.readIds(address).pipe(
        switchMap(() => this.readPage(accountId, 0)),
      );
    });
  }

  private readIds({ accountId, userId }: UserAddress): Observable<unknown> {
    return this.users.joinedRooms(accountId, userId).pipe(
      catchError((error: unknown) =>
        isNotFound(error) ? of('not-found' as const) : throwError(() => error),
      ),
      tap((ids) => this.roomIds.set(ids)),
    );
  }

  private readPage(
    accountId: string,
    start: number,
  ): Observable<AdminPage<UserRoom>> {
    const ids = this.knownIds();
    const end = start + ROOMS_PER_PAGE;
    return from(ids.slice(start, end)).pipe(
      mergeMap(
        (roomId, index) =>
          this.describe(accountId, roomId).pipe(
            map((summary) => ({ index, room: { roomId, summary } })),
          ),
        REQUESTS_AT_ONCE,
      ),
      toArray(),
      map((answers) => ({
        items: answers
          .sort((a, b) => a.index - b.index)
          .map(({ room }) => room),
        next: end < ids.length ? String(end) : null,
      })),
    );
  }

  /** Null when the server refuses this room. A failure that would meet every room is thrown. */
  private describe(
    accountId: string,
    roomId: string,
  ): Observable<AdminRoomSummary | null> {
    return this.roomDetails.summary(accountId, roomId).pipe(
      catchError((error: unknown) => {
        if (!isRefusal(error) || isAboutEveryRequest(error)) {
          return throwError(() => error);
        }
        if (!isNotFound(error)) {
          reportMatrixRequestFailure("describe a user's room", error);
        }
        return of(null);
      }),
    );
  }
}

/** An expired sign-in or a rate limit, which say nothing about the room asked for. */
function isAboutEveryRequest(error: unknown): boolean {
  const { httpStatus } = describeMatrixRequestFailure(error).diagnostic;
  return httpStatus === 401 || httpStatus === 429;
}
