import { Injectable, inject } from '@angular/core';
import { HTTPError } from 'matrix-js-sdk';
import {
  EMPTY,
  Observable,
  catchError,
  exhaustMap,
  filter,
  forkJoin,
  interval,
  map,
  of,
  startWith,
  switchMap,
  take,
  throwError,
  timeout,
} from 'rxjs';
import {
  PAGE_SIZE,
  nextPage,
  type AdminPage,
  type RawNextPage,
} from './admin-page.model';
import { READ_TIMEOUT_MS } from './admin-request';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { visibleName } from './visible-name';

export interface AdminRoomSummary {
  readonly roomId: string;
  readonly name: string | null;
  readonly alias: string | null;
  readonly members: number;
  readonly encrypted: boolean;
}

export interface AdminRoom extends AdminRoomSummary {
  readonly avatarMxc: string | null;
  readonly creator: string | null;
  readonly version: string | null;
  readonly joinRule: string | null;
  readonly localMembers: number;
  /** Null when the server doesn't say. */
  readonly blocked: boolean | null;
}

export type RoomDeletion =
  | { readonly kind: 'running' }
  | { readonly kind: 'done'; readonly notRemoved: number }
  | { readonly kind: 'failed' }
  /** The server no longer knows this deletion. */
  | { readonly kind: 'unknown' };

interface RawRoom {
  readonly room_id: string;
  readonly name?: unknown;
  readonly canonical_alias?: unknown;
  readonly joined_members?: unknown;
  readonly joined_local_members?: unknown;
  readonly encryption?: unknown;
  readonly avatar?: unknown;
  readonly creator?: unknown;
  readonly version?: unknown;
  readonly join_rules?: unknown;
}

interface RawDeletion {
  readonly delete_id?: unknown;
  /** Older servers have `shutting_down` and `purging` in place of `active`. */
  readonly status?: unknown;
  readonly shutdown_room?: {
    readonly failed_to_kick_users?: readonly string[] | null;
  } | null;
}

const POLL_MS = 2000;
/** How far one request looks for an address before it leaves it to the admin to go on. */
const MAX_PAGES = 5;

/** The rooms a homeserver knows. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminRoomsService {
  private readonly requests = inject(ServerAdminRequests);

  rooms(
    accountId: string,
    query: { search: string; from: string | null },
  ): Observable<AdminPage<AdminRoomSummary>> {
    return this.searchRooms(accountId, query, MAX_PAGES);
  }

  /** May end without a room but with a next page, when none on `pagesLeft` pages matched. */
  private searchRooms(
    accountId: string,
    { search, from }: { search: string; from: string | null },
    pagesLeft: number,
  ): Observable<AdminPage<AdminRoomSummary>> {
    const alias = aliasLocalpart(search);
    return this.requests
      .get<RawNextPage & { readonly rooms: readonly RawRoom[] }>(
        accountId,
        '/v1/rooms',
        {
          limit: PAGE_SIZE,
          // The server refuses an empty search.
          ...(search && { search_term: alias ?? search }),
          ...(from !== null && { from }),
        },
      )
      .pipe(
        switchMap((page) => {
          const found = page.rooms.map(toSummary);
          const items =
            alias === null
              ? found
              : found.filter((room) => isCalled(room, search));
          const next = pageAfter(from, nextPage(page));
          const isMissed = found.length > 0 && !items.length;
          if (isMissed && next !== null && pagesLeft > 1) {
            return this.searchRooms(
              accountId,
              { search, from: next },
              pagesLeft - 1,
            );
          }
          return !found.length && search.startsWith('!')
            ? this.roomWithId(accountId, search)
            : of({ items, next });
        }),
      );
  }

  /** What a list shows of one room: one request, unlike `room`. */
  summary(accountId: string, roomId: string): Observable<AdminRoomSummary> {
    return this.requests
      .get<RawRoom>(accountId, roomPath(roomId))
      .pipe(map(toSummary));
  }

  room(accountId: string, roomId: string): Observable<AdminRoom> {
    return forkJoin([
      this.requests.get<RawRoom>(accountId, roomPath(roomId)),
      this.blocked(accountId, roomId),
    ]).pipe(map(([raw, blocked]) => toRoom(raw, blocked)));
  }

  /** All of them at once: the server has no pages for this. */
  members(accountId: string, roomId: string): Observable<readonly string[]> {
    return this.requests
      .get<{ readonly members?: readonly string[] | null }>(
        accountId,
        `${roomPath(roomId)}/members`,
      )
      .pipe(
        map(({ members }) => {
          if (!Array.isArray(members)) {
            throw new ServerAdminError('unsupported');
          }
          return members;
        }),
      );
  }

  /** Nobody on the server can join a blocked room. */
  setBlocked(
    accountId: string,
    roomId: string,
    blocked: boolean,
  ): Observable<void> {
    return this.requests
      .send(accountId, 'PUT', `${roomPath(roomId)}/block`, { block: blocked })
      .pipe(map(() => undefined));
  }

  /**
   * Remove the server's members and purge its copy. Answers the deletion's ID; the server
   * carries on by itself, see {@link followDeletion}. As it only schedules the deletion, this
   * gives up after a time, unlike other writes; the server may be deleting all the same.
   */
  startDeletion(
    accountId: string,
    roomId: string,
    options: { block: boolean },
  ): Observable<string> {
    return this.requests
      .send<{ readonly delete_id?: unknown }>(
        accountId,
        'DELETE',
        deletionPath(roomId),
        { block: options.block, purge: true },
      )
      .pipe(
        map(({ delete_id }) => {
          // Not a ServerAdminError: the server may be deleting all the same.
          if (typeof delete_id !== 'string') {
            throw new Error('The answer to the deletion has no ID.');
          }
          return delete_id;
        }),
        timeout(READ_TIMEOUT_MS),
      );
  }

  /**
   * The ID of a deletion of the room that is under way, for when the answer to
   * {@link startDeletion} was lost. The server leaves out one it has not begun yet.
   */
  runningDeletion(
    accountId: string,
    roomId: string,
  ): Observable<string | null> {
    return this.requests
      .get<{ readonly results: readonly RawDeletion[] }>(
        accountId,
        `${deletionPath(roomId)}/delete_status`,
      )
      .pipe(
        map(({ results }) => {
          const running = results.find(
            (raw) => toDeletion(raw).kind === 'running',
          );
          return text(running?.delete_id);
        }),
        catchError((error: unknown) =>
          error instanceof ServerAdminError && error.failure === 'not-found'
            ? of(null)
            : throwError(() => error),
        ),
      );
  }

  /**
   * `running` at once, then how the deletion ended. Unsubscribing stops the asking, not the
   * deletion.
   */
  followDeletion(
    accountId: string,
    deleteId: string,
  ): Observable<RoomDeletion> {
    return interval(POLL_MS).pipe(
      // A slow answer must not be overtaken by the next question.
      exhaustMap(() => this.ended(accountId, deleteId)),
      take(1),
      startWith<RoomDeletion>({ kind: 'running' }),
    );
  }

  /** One question about a deletion; answers only once it has ended. */
  private ended(accountId: string, deleteId: string): Observable<RoomDeletion> {
    return this.requests
      .get<RawDeletion>(
        accountId,
        `/v2/rooms/delete_status/${encodeURIComponent(deleteId)}`,
      )
      .pipe(
        map(toDeletion),
        filter(({ kind }) => kind !== 'running'),
        catchError((error: unknown) => {
          if (
            error instanceof ServerAdminError &&
            error.failure !== 'not-signed-in'
          ) {
            return of<RoomDeletion>({ kind: 'unknown' });
          }
          // Anything passing is asked again at the next turn.
          return isFinal(error) ? throwError(() => error) : EMPTY;
        }),
      );
  }

  /** Tuwunel's list is not searched by ID. */
  private roomWithId(
    accountId: string,
    roomId: string,
  ): Observable<AdminPage<AdminRoomSummary>> {
    return this.summary(accountId, roomId).pipe(
      map((room) => ({ items: [room], next: null })),
      catchError((error: unknown) =>
        error instanceof ServerAdminError && error.failure === 'not-found'
          ? of({ items: [], next: null })
          : throwError(() => error),
      ),
    );
  }

  private blocked(
    accountId: string,
    roomId: string,
  ): Observable<boolean | null> {
    return this.requests
      .get<{ readonly block?: unknown }>(accountId, `${roomPath(roomId)}/block`)
      .pipe(
        map(({ block }) => (typeof block === 'boolean' ? block : null)),
        // A server without this must still show the room.
        catchError((error: unknown) =>
          error instanceof ServerAdminError && error.failure === 'unsupported'
            ? of(null)
            : throwError(() => error),
        ),
      );
  }
}

/**
 * The part of an address between `#` and `:`, also of one typed in part; null for other text.
 * Synapse compares only that part, so it finds nothing by a whole address.
 */
function aliasLocalpart(search: string): string | null {
  return /^#([^:]+)/.exec(search)?.[1] ?? null;
}

/** Null when `next` is not past `from`, or the list would never end. */
function pageAfter(from: string | null, next: string | null): string | null {
  return next === from || Number(next) <= Number(from) ? null : next;
}

function isCalled({ name, alias }: AdminRoomSummary, search: string): boolean {
  return [name, alias].some((text) =>
    text?.toLowerCase().includes(search.toLowerCase()),
  );
}

function roomPath(roomId: string): string {
  return `/v1/rooms/${encodeURIComponent(roomId)}`;
}

function deletionPath(roomId: string): string {
  return `/v2/rooms/${encodeURIComponent(roomId)}`;
}

/** Whether asking again cannot help. */
function isFinal(error: unknown): boolean {
  if (error instanceof ServerAdminError) return true;
  const status = error instanceof HTTPError ? error.httpStatus : undefined;
  return (
    status !== undefined && status < 500 && status !== 408 && status !== 429
  );
}

function toDeletion({ status, shutdown_room }: RawDeletion): RoomDeletion {
  switch (status) {
    case 'complete':
      return {
        kind: 'done',
        notRemoved: shutdown_room?.failed_to_kick_users?.length ?? 0,
      };
    case 'failed':
    case 'cancelled':
      return { kind: 'failed' };
    default:
      return { kind: 'running' };
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function count(value: unknown): number {
  return Number.isFinite(value) ? (value as number) : 0;
}

function toSummary(raw: RawRoom): AdminRoomSummary {
  return {
    roomId: raw.room_id,
    name: visibleName(raw.name),
    alias: text(raw.canonical_alias),
    members: count(raw.joined_members),
    encrypted: text(raw.encryption) !== null,
  };
}

function toRoom(raw: RawRoom, blocked: boolean | null): AdminRoom {
  return {
    ...toSummary(raw),
    avatarMxc: text(raw.avatar),
    creator: text(raw.creator),
    version: text(raw.version),
    joinRule: text(raw.join_rules),
    localMembers: count(raw.joined_local_members),
    blocked,
  };
}
