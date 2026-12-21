import {
  Injectable,
  type Signal,
  type WritableSignal,
  inject,
  signal,
} from '@angular/core';
import {
  EventType,
  type MatrixClient,
  type MatrixEvent,
  type RoomState,
  RoomStateEvent,
} from 'matrix-js-sdk';
import { Observable, defer, from, map, switchMap, throwError } from 'rxjs';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import {
  liveRoomState,
  roomVia,
  notSignedInError,
  accountUnavailableError,
  KeyedError,
} from '@trinity/util/matrix';
import {
  compareOrder,
  isValidOrder,
  orderBetween,
  spreadOrders,
} from './space-child-order';
import {
  ROOM_LIBRARY_GOVERNANCE_POLICY,
  assertRoomLibraryGovernance,
} from './room-library-governance-policy';

/** The `m.space.child` content this client writes and reads back. */
interface SpaceChildContent {
  via: string[];
  suggested?: boolean;
  order?: string;
}

export interface SpaceChildLink {
  childId: string;
  via: string[];
  suggested: boolean;
  order: string;
}

/** The exact state-event values whose sync echoes complete a curation write. */
export interface SpaceChildWriteReceipt {
  readonly expectedLinks: readonly SpaceChildLink[];
}

/**
 * State-backed `m.space.child` links and exact-Account curation writes. Writes preserve
 * the whole live event because Matrix replaces state rather than merging it.
 */
@Injectable({ providedIn: 'root' })
export class SpaceChildrenService {
  private readonly matrix = inject(MatrixClientService);
  private readonly governance = inject(ROOM_LIBRARY_GOVERNANCE_POLICY);

  private readonly links = new Map<
    string,
    WritableSignal<readonly SpaceChildLink[]>
  >();

  /** Filter the shared state-event stream to watched child-link changes. */
  private readonly onStateEvent = (event: MatrixEvent): void => {
    const roomId = event.getRoomId();
    if (
      event.getType() === EventType.SpaceChild &&
      roomId &&
      this.links.has(roomId)
    ) {
      // Through the projection's scheduler so a reorder — which `writeAll` sends as one
      // state event PER SIBLING — echoes back as a single rebuild.
      this.projection.schedule();
    }
  };

  private readonly projection = projectFromClient({
    id: 'rooms.space-children',
    matrix: this.matrix,
    bind: (client) => client.on(RoomStateEvent.Events, this.onStateEvent),
    unbind: (client) => client.off(RoomStateEvent.Events, this.onStateEvent),
    // Takes the `client` argument rather than re-reading `matrix.instance`: a rebuild
    // coalesced from account A's events can drain after the active client is already B.
    // Most services here still re-read the instance; new code should not (see
    // project-from-client.ts).
    rebuild: (client) => {
      for (const [spaceId, state] of this.links) {
        state.set(readLinksFrom(client, spaceId));
      }
    },
    // No `reset`: disconnect must NOT clear these. Mounted surfaces would render an empty list
    // as "this space has no rooms", a wrong answer; the last known links are the honest thing
    // to show until a reconnect re-seeds them.
  });

  /**
   * A space's child links, live; the read every curation surface should use. Memoized per
   * space id and seeded synchronously from current state, so a field initializer sees no
   * blank first frame.
   */
  linksFor(spaceId: string): Signal<readonly SpaceChildLink[]> {
    let state = this.links.get(spaceId);
    if (!state) {
      state = signal<readonly SpaceChildLink[]>(
        readLinksFrom(this.readClient(), spaceId),
        // Structural: an `m.space.child` write that changes nothing this projection
        // exposes (or a rebuild triggered by a sibling space) must not tick consumers.
        { equal: sameLinks },
      );
      this.links.set(spaceId, state);
    }
    return state.asReadonly();
  }

  /** Cold active-Account projection retained by the Room Library session lifetime. */
  runProjection(): Observable<void> {
    return this.projection.run();
  }

  /**
   * The client to read through: the one the listeners are on, falling back to the active
   * instance so {@link linksFor} still seeds before the session lifetime starts.
   */
  private readClient(): MatrixClient | null {
    return (
      this.projection.client() ??
      (this.matrix.isInitialized ? this.matrix.instance : null)
    );
  }

  /**
   * Whether the signed-in user may curate `spaceId` (send `m.space.child` in it), from live
   * power levels, so the UI can hide controls the server would reject.
   */
  canCurate(spaceId: string): boolean {
    const state = this.spaceState(spaceId);
    const userId = this.matrix.isInitialized
      ? this.matrix.instance.getUserId()
      : null;
    if (!state || !userId) {
      return false;
    }
    return !!state.maySendStateEvent(EventType.SpaceChild, userId);
  }

  /**
   * Every child link currently on `spaceId`, read straight from live state: the write paths'
   * read half. A surface that renders links wants {@link linksFor}.
   */
  childLinks(spaceId: string): SpaceChildLink[] {
    return readChildLinks(this.spaceState(spaceId));
  }

  /** Read child links from one exact Account without falling through to Active Account. */
  childLinksFor(accountId: string, spaceId: string): SpaceChildLink[] {
    const room = this.matrix.clientFor(accountId)?.getRoom(spaceId);
    return readChildLinks(room ? liveRoomState(room) : null);
  }

  /** The current link for one child, or `null` when it is not in the space. */
  currentLink(spaceId: string, childId: string): SpaceChildLink | null {
    return (
      this.childLinks(spaceId).find((link) => link.childId === childId) ?? null
    );
  }

  /**
   * Link an already-joined room into `spaceId`.
   *
   * Only the space's `m.space.child` is written, deliberately not the room's `m.space.parent`:
   * that needs power in the ROOM, which the curator often lacks, and a failure there would
   * leave the child half-linked after the link that matters succeeded. The parent event is
   * advisory; the child event is what puts the room in the space.
   */
  addExistingRoom(
    accountId: string,
    spaceId: string,
    childId: string,
  ): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      assertRoomLibraryGovernance(
        this.governance.authorize(
          { accountId, roomId: spaceId },
          'curate-space',
        ),
      );
      const room = client.getRoom(spaceId);
      const state = room ? liveRoomState(room) : null;
      const links = readChildLinks(state);
      if (links.some((link) => link.childId === childId)) {
        // Already a child. Re-sending would be harmless but would reset any curation the
        // link already carries, so treat it as a no-op.
        return from(Promise.resolve()).pipe(map(() => void 0));
      }
      const last = links.at(-1);
      // Appended, not inserted, so an admin's arrangement is undisturbed. No key at all
      // sorts as unordered, which the spec puts last: the only place after an unordered
      // last child, and where a null gap lands too.
      const order =
        last && !last.order ? null : orderBetween(last?.order ?? '', '');
      const content: SpaceChildContent = {
        via: viaFor(client, childId),
        ...(order ? { order } : {}),
      };
      return from(
        client.sendStateEvent(spaceId, EventType.SpaceChild, content, childId),
      ).pipe(map(() => void 0));
    });
  }

  /**
   * Unlink one child from an exact Account's Space without changing membership in either
   * Room. Matrix removes a child link by replacing it with an empty state event.
   */
  removeExistingRoom(
    accountId: string,
    spaceId: string,
    childId: string,
  ): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => accountUnavailableError());
      }
      assertRoomLibraryGovernance(
        this.governance.authorize(
          { accountId, roomId: spaceId },
          'curate-space',
        ),
      );
      return from(
        client.sendStateEvent(spaceId, EventType.SpaceChild, {}, childId),
      ).pipe(map(() => void 0));
    });
  }

  /** Flag an exact Account's child as `suggested`, preserving its routing and order. */
  setSuggested(
    accountId: string,
    spaceId: string,
    childId: string,
    suggested: boolean,
  ): Observable<SpaceChildWriteReceipt> {
    return this.rewriteLink(accountId, spaceId, childId, (link) => ({
      ...link,
      suggested,
    }));
  }

  /**
   * Move `childId` directly before `beforeChildId`, or to the end when that is `null`.
   *
   * Normally one write: a key is minted between the two neighbours. When no such key exists
   * (neighbours with no gap, or a key another client wrote that this one cannot do arithmetic
   * against) the whole sibling list is renumbered, which is several writes; {@link spreadOrders}
   * leaves room so the next move is a single write again. The same happens when the child
   * lands after one that has no order, since any minted key sorts ahead of that one.
   *
   * Children with no order have no position of their own: `shownOrder` is the list the caller
   * chose the move from, and decides where they sit.
   */
  moveChildBefore(
    accountId: string,
    spaceId: string,
    childId: string,
    beforeChildId: string | null,
    shownOrder: readonly string[] = [],
  ): Observable<SpaceChildWriteReceipt> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => accountUnavailableError());
      }
      const links = inShownOrder(readLinksFrom(client, spaceId), shownOrder);
      const moving = links.find((link) => link.childId === childId);
      if (!moving) {
        return throwError(
          () =>
            new KeyedError(
              'That room is not in this space.',
              'rooms.shell.notInSpace',
            ),
        );
      }
      const remaining = links.filter((link) => link.childId !== childId);
      const target = beforeChildId
        ? remaining.findIndex((link) => link.childId === beforeChildId)
        : remaining.length;
      if (target === -1) {
        return throwError(
          () =>
            new KeyedError(
              'That room is not in this space.',
              'rooms.shell.notInSpace',
            ),
        );
      }
      const prev = target > 0 ? remaining[target - 1].order : '';
      const next = target < remaining.length ? remaining[target].order : '';
      const minted =
        target > 0 && prev === '' ? null : orderBetween(prev, next);
      if (minted !== null) {
        return this.writeLink(accountId, spaceId, {
          ...moving,
          order: minted,
        });
      }
      // No gap: renumber every sibling in the order they should end up in.
      const reordered = [
        ...remaining.slice(0, target),
        moving,
        ...remaining.slice(target),
      ];
      const keys = spreadOrders(reordered.length);
      return this.writeAll(
        accountId,
        spaceId,
        reordered.map((link, index) => ({ ...link, order: keys[index] })),
      );
    });
  }

  /** Read-modify-write one child link, so `via` always survives. */
  private rewriteLink(
    accountId: string,
    spaceId: string,
    childId: string,
    change: (link: SpaceChildLink) => SpaceChildLink,
  ): Observable<SpaceChildWriteReceipt> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => accountUnavailableError());
      }
      const link =
        readLinksFrom(client, spaceId).find(
          (candidate) => candidate.childId === childId,
        ) ?? null;
      if (!link) {
        return throwError(
          () =>
            new KeyedError(
              'That room is not in this space.',
              'rooms.shell.notInSpace',
            ),
        );
      }
      return this.writeLink(accountId, spaceId, change(link));
    });
  }

  private writeLink(
    accountId: string,
    spaceId: string,
    link: SpaceChildLink,
  ): Observable<SpaceChildWriteReceipt> {
    const content: SpaceChildContent = {
      via: link.via,
      ...(link.suggested ? { suggested: true } : {}),
      ...(link.order ? { order: link.order } : {}),
    };
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) {
        return throwError(() => accountUnavailableError());
      }
      assertRoomLibraryGovernance(
        this.governance.authorize(
          { accountId, roomId: spaceId },
          'curate-space',
        ),
      );
      return from(
        client.sendStateEvent(
          spaceId,
          EventType.SpaceChild,
          content,
          link.childId,
        ),
      ).pipe(map(() => ({ expectedLinks: [link] })));
    });
  }

  /** Write links one after another, so a renumber cannot interleave with itself. */
  private writeAll(
    accountId: string,
    spaceId: string,
    links: readonly SpaceChildLink[],
  ): Observable<SpaceChildWriteReceipt> {
    return links
      .reduce<Observable<void>>(
        (chain, link) =>
          chain.pipe(
            switchMap(() =>
              this.writeLink(accountId, spaceId, link).pipe(map(() => void 0)),
            ),
          ),
        from(Promise.resolve()).pipe(map(() => void 0)),
      )
      .pipe(map(() => ({ expectedLinks: links })));
  }

  private spaceState(spaceId: string) {
    if (!this.matrix.isInitialized) {
      return null;
    }
    const room = this.matrix.instance.getRoom(spaceId);
    return room ? liveRoomState(room) : null;
  }
}

/**
 * The child links a space's state declares, ordered the way the spec sorts them.
 *
 * Kept here, not beside `spaceChildIdsOf` in `room-projection.ts`: that file uses
 * `localeCompare`, and parking this code-point {@link compareOrder} next to it invites
 * "unifying" them, which would change visible sidebar ordering.
 */
function readChildLinks(state: RoomState | null | undefined): SpaceChildLink[] {
  if (!state) {
    return [];
  }
  return (
    state
      .getStateEvents(EventType.SpaceChild)
      .map((event) => {
        const content = event.getContent();
        const via = Array.isArray(content['via'])
          ? (content['via'] as unknown[]).filter(
              (server): server is string => typeof server === 'string',
            )
          : [];
        const order =
          typeof content['order'] === 'string' ? content['order'] : '';
        return {
          childId: event.getStateKey() ?? '',
          via,
          suggested: content['suggested'] === true,
          // An order the spec rejects must be treated as no order at all, or this client
          // sorts by a key every other client ignores.
          order: isValidOrder(order) ? order : '',
        };
      })
      // An empty `via` is the spec's tombstone for a removed child, not a live link.
      .filter((link) => link.childId && link.via.length > 0)
      .sort(
        (a, b) =>
          compareOrder(a.order, b.order) || (a.childId < b.childId ? -1 : 1),
      )
  );
}

/** `links` with the ties between equal orders broken by position in `shown`, then as before. */
function inShownOrder(
  links: readonly SpaceChildLink[],
  shown: readonly string[],
): SpaceChildLink[] {
  const rank = new Map(shown.map((childId, index) => [childId, index]));
  const at = (link: SpaceChildLink) => rank.get(link.childId) ?? shown.length;
  return [...links].sort(
    (a, b) => compareOrder(a.order, b.order) || at(a) - at(b),
  );
}

/** The links a space declares right now, or none when the room is unknown. */
function readLinksFrom(
  client: MatrixClient | null,
  spaceId: string,
): SpaceChildLink[] {
  const room = client?.getRoom(spaceId);
  return readChildLinks(room ? liveRoomState(room) : undefined);
}

/**
 * Whether two link lists say the same thing, so an unrelated rebuild does not tick every
 * consumer. Compares `via` element-wise: it is what keeps a child joinable, so a change
 * there matters even though nothing renders it.
 */
function sameLinks(
  a: readonly SpaceChildLink[],
  b: readonly SpaceChildLink[],
): boolean {
  return (
    a.length === b.length &&
    a.every((link, index) => {
      const other = b[index];
      return (
        link.childId === other.childId &&
        link.suggested === other.suggested &&
        link.order === other.order &&
        link.via.length === other.via.length &&
        link.via.every((server, i) => server === other.via[i])
      );
    })
  );
}

/**
 * Servers to route a join through, preferring the child room's own over ours: a `via`
 * naming only our homeserver is useless for a room we do not host. A room version 12
 * child ID names no server, so its joined members' servers stand in before ours.
 */
function viaFor(client: MatrixClient, childId: string): string[] {
  const fromId = roomVia(childId);
  if (fromId.length > 0) {
    return fromId;
  }
  const fromMembers = roomVia(
    childId,
    client
      .getRoom(childId)
      ?.getJoinedMembers()
      .map(({ userId }) => userId) ?? [],
  );
  if (fromMembers.length > 0) {
    return fromMembers;
  }
  const userId = client.getUserId() ?? '';
  return userId.includes(':') ? [userId.split(':').slice(1).join(':')] : [];
}
