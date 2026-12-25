import { Injectable, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  ClientEvent,
  EventType,
  MatrixEventEvent,
  RoomEvent,
  RoomMemberEvent,
  RoomStateEvent,
  RoomStickyEventsEvent,
  type EmittedEvents,
  type EventTimeline,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomMember,
  type RoomState,
} from 'matrix-js-sdk';
import { Observable, defer, from, map, of, tap, throwError } from 'rxjs';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { injectNameCollator, SPOILER_LABEL } from '@trinity/runtime/i18n';
import {
  RoomEncryptionFlags,
  type UnencryptedMark,
  notSignedInError,
} from '@trinity/util/matrix';
import {
  buildRoomSummary,
  compareRoomSummaries,
  decryptionChangesRow,
  directMapOf,
  sdkMovedRow,
  reuseUnchanged,
  roomCall,
  sameRooms,
} from './room-projection';
import { PendingUnreadMarks } from './pending-unread-marks';
import { type RoomLibraryGovernanceKey } from './room-library-governance-policy';
import {
  RoomCommands,
  type CreateRoomOptions,
  type InviteHistory,
} from './room-commands';
import { RoomReadState } from './room-read-state';
import { RoomTyping } from './room-typing';

export {
  InviteBlockedError,
  type CreateRoomOptions,
  type InviteHistory,
} from './room-commands';

/** Room Library's authoritative answer for one Account-and-Room selection. */
export type RoomLibrarySelectionAvailability =
  'available' | 'unconfirmed' | 'unavailable';

/** Exact Account-owned organisation preferences projected from a synced Room. */
export interface RoomOrganisationSnapshot {
  readonly favourite: boolean;
  readonly lowPriority: boolean;
}

/** A joinable room shown in the channel sidebar. */
export interface RoomSummary {
  id: string;
  /** The signed-in account this room belongs to (its user id) — for the mixed view. */
  accountId: string;
  /**
   * Every mixed account joined to this room. Usually just `[accountId]`, but a room both
   * mixed accounts are in is shown as ONE row whose unread is the loudest of the two — so
   * idempotent actions (mark read, mute, favourite) must reach all of them, or the badge
   * the merge produced could never be cleared.
   */
  accountIds: readonly string[];
  name: string;
  initial: string;
  avatarMxc: string | null;
  topic: string;
  memberCount: number;
  /** Whether the room has encryption enabled (`m.room.encryption`). */
  encrypted: boolean;
  /** Total unread notifications (drives the unread highlight). */
  unreadCount: number;
  /** Unread mentions/highlights (drives the red badge). */
  highlightCount: number;
  /** Convenience flag: there are unread notifications, or the room is flagged unread. */
  hasUnread: boolean;
  /** A call in the room has a live member, so the row shows the call marker. */
  callActive: boolean;
  /** The user flagged this room to come back to (`m.marked_unread`, MSC2867). */
  markedUnread: boolean;
  /** Single-line preview of the room's most recent message (`''` when none). */
  lastMessage: string;
  /** The not-encrypted mark for {@link lastMessage}, or null when it needs none. */
  lastMessageMark: UnencryptedMark | null;
  /** Last-activity timestamp (ms), used to order the list by recency. */
  activityTs: number;
  /** Whether the room carries the `m.favourite` tag — favourite to the top of the list. */
  favourite: boolean;
  /**
   * Whether the room carries the `m.lowpriority` tag — sunk to the bottom of the list, into
   * its own group. A room may hold this and `m.favourite` at once; favourite wins.
   */
  lowPriority: boolean;
  /**
   * For a direct message, the other participant's user id (from the `m.direct` map);
   * undefined for a non-DM room. Lets the sidebar show the counterpart's online status.
   */
  directUserId?: string;
}

/**
 * Read model over the synced `MatrixClient`: joined rooms as plain view models (components
 * never touch `matrix-js-sdk`), recomputed as the client syncs; Application Runtime retains the
 * projection lifetime. Space rooms are excluded from {@link rooms}; spaces are a separate read
 * model ({@link SpacesService}).
 */
@Injectable({ providedIn: 'root' })
export class RoomLibraryService {
  private readonly matrix = inject(MatrixClientService);

  /**
   * The other party in each of our DMs, refreshed by {@link refresh}. A DM has no
   * `m.room.avatar`, so its row's picture comes from this member, which makes the room list
   * depend on member state.
   */
  private dmPeers: ReadonlySet<string> = new Set();

  private readonly marks = inject(PendingUnreadMarks);
  private readonly nameCollator = injectNameCollator();
  private readonly spoiler = inject(SPOILER_LABEL);
  /** A language change re-sorts through the projection; the list is current for the collator it was built with. */
  private readonly resortOnLanguageChange = toObservable(this.nameCollator)
    .pipe(takeUntilDestroyed())
    .subscribe((collator) => {
      if (this.builtWithCollator && collator !== this.builtWithCollator)
        this.projection.schedule();
    });
  /**
   * A pending mark on the shown account redraws its row: at once when set, so the click lands,
   * and on the next rebuild when dropped, which can happen in the middle of applying a /sync.
   */
  private readonly marksChanged = this.marks.changes
    .pipe(takeUntilDestroyed())
    .subscribe(({ client, roomId }) => {
      if (!this.matrix.isInitialized || this.matrix.instance !== client) return;
      if (this.marks.get(client, roomId) === undefined) {
        this.onRoomChanged(roomId);
      } else {
        this.markDirty(roomId);
        this.refresh();
      }
    });
  private readonly readState = new RoomReadState(
    (accountId) => this.clientOwning(accountId),
    () => this.refresh(),
  );
  private readonly commands = new RoomCommands();
  /** Room lock marks: the room state, or else the active Account's crypto store. */
  private encryption = new RoomEncryptionFlags();

  private readonly typing = new RoomTyping(() => this.projection.client());

  /** Someone in a room joined, left, or changed their profile. */
  private readonly onMemberChanged = (
    _event: MatrixEvent,
    state: RoomState,
    member: RoomMember,
  ): void => {
    // A DM peer's profile can arrive or change without a sync (`loadMembersIfNeeded` from opening
    // a member list) and their avatar IS the room's picture. Gated on the DM map so a member
    // event in a large room does not rebuild the list, which is why this listener stays out of
    // the coalesced rebuild. A profile is not one room's, so every row is rebuilt.
    if (this.dmPeers.has(member.userId)) {
      this.rebuildAll = true;
      this.projection.schedule();
    } else {
      this.markDirty(state.roomId);
    }
  };

  /**
   * Rooms whose rows the next {@link refresh} rebuilds; every other row keeps its summary.
   * Events mark a room here rather than rebuilding it, so a sync rebuilds the rooms it touched.
   */
  private dirtyRooms = new Set<string>();
  /** Per room, stops what re-reads its row when a call membership changes with no client event. */
  private readonly callWatches = new Map<string, () => void>();
  /** Rebuild every row next time: something that no single room names has changed. */
  private rebuildAll = true;
  /** Sync state of the last rebuild; a change (a reconnect, a catch-up) rebuilds every row. */
  private builtAtSyncState: string | null = null;
  private builtWithCollator: Intl.Collator | null = null;

  /** Mark a room's row for the next rebuild, or every row when the event names no room. */
  private markDirty(roomId: string | undefined): void {
    if (roomId) this.dirtyRooms.add(roomId);
    else this.rebuildAll = true;
  }

  /** A room-naming event that changes the row on its own, not only alongside a sync. */
  private onRoomChanged(roomId: string | undefined): void {
    this.markDirty(roomId);
    this.projection.schedule();
  }

  private readonly onRoomEvent = (_event: unknown, room?: Room): void =>
    this.onRoomChanged(room?.roomId);

  /** A change the next sync's rebuild picks up, as it did when every sync rebuilt every row. */
  private readonly onRoomTouched = (
    _event: MatrixEvent | undefined,
    room: Room | undefined,
  ): void => this.markDirty(room?.roomId);

  private readonly onStateEvent = (
    event: MatrixEvent,
    state: RoomState | undefined,
  ): void => {
    const type = event.getType?.();
    // An upgrade (tombstone, or the successor's create event) can change more than one row.
    if (type === EventType.RoomTombstone || type === EventType.RoomCreate) {
      this.rebuildAll = true;
    } else {
      this.markDirty(state?.roomId ?? event.getRoomId?.());
    }
  };

  /** Account data (`m.direct`, push rules) belongs to no one room. */
  private readonly onAccountData = (): void => {
    this.rebuildAll = true;
    this.projection.schedule();
  };

  /**
   * The live timeline each row was built from, or null when it was empty. The list does not
   * rebuild on every timeline event, so a row is re-read when history pages into a room
   * whose timeline was empty or has been replaced since (a rewind after an unblock), or its
   * preview and order would stay as they were until the next sync.
   */
  private builtFrom = new Map<string, EventTimeline | null>();
  private readonly onTimeline = (
    event: MatrixEvent | undefined,
    room: Room | undefined,
    toStartOfTimeline: boolean | undefined,
  ): void => {
    this.markDirty(room?.roomId ?? event?.getRoomId());
    if (
      toStartOfTimeline &&
      room &&
      this.builtFrom.has(room.roomId) &&
      this.builtFrom.get(room.roomId) !== room.getLiveTimeline()
    ) {
      this.projection.schedule();
    }
  };

  /**
   * In an encrypted room the SDK raises the unread count, and the preview can show the message,
   * only once it decrypts, after the Sync that carried it. History decrypting on a scroll-back
   * changes neither, so it does not rebuild the list.
   */
  private readonly onDecrypted = (event: MatrixEvent): void => {
    this.markDirty(event.getRoomId());
    const client = this.projection.client();
    if (client && decryptionChangesRow(client, event)) {
      this.projection.schedule();
    }
  };

  /** Who is typing, per room; see {@link RoomTyping.typingByRoom}. */
  readonly typingByRoom = this.typing.typingByRoom;

  private readonly _rooms = signal<RoomSummary[]>([], { equal: sameRooms });
  readonly rooms = this._rooms.asReadonly();

  /**
   * Room ids the `m.direct` account-data map records as direct messages, recomputed on each
   * {@link refresh}, so read-only consumers can tag a joined room as a DM without re-reading
   * account data. Non-authoritative for membership: a DM we have left still appears here until
   * the map is rewritten.
   */
  private readonly _directRoomIds = signal<ReadonlySet<string>>(new Set());
  readonly directRoomIds = this._directRoomIds.asReadonly();

  /** The room-naming listeners {@link projection} binds; each marks the row it changes. */
  private readonly roomListeners: readonly [
    EmittedEvents,
    (...args: never[]) => void,
  ][] = [
    // Name, receipts (a read clears the count), tags (favourite re-sorts), room account data
    // (marked unread) and the edit a preview resolves to can all change with no sync.
    [RoomEvent.Name, (room?: Room) => this.onRoomChanged(room?.roomId)],
    [RoomEvent.Receipt, this.onRoomEvent],
    [RoomEvent.Tags, this.onRoomEvent],
    [RoomEvent.AccountData, this.onRoomEvent],
    [
      MatrixEventEvent.Replaced,
      (event?: MatrixEvent) => this.onRoomChanged(event?.getRoomId()),
    ],
    [ClientEvent.AccountData, this.onAccountData],
    [MatrixEventEvent.Decrypted, this.onDecrypted],
    [RoomEvent.Timeline, this.onTimeline],
    [
      RoomEvent.TimelineReset,
      (room: Room | undefined) => this.markDirty(room?.roomId),
    ],
    [RoomEvent.Redaction, this.onRoomTouched],
    [RoomEvent.RedactionCancelled, this.onRoomTouched],
    [RoomEvent.LocalEchoUpdated, this.onRoomTouched],
    [RoomStateEvent.Events, this.onStateEvent],
    [RoomStateEvent.Members, this.onMemberChanged],
  ];

  /**
   * Active-Account Projection Runtime entry: {@link projectFromClient} owns listener identity,
   * coalescing, switching and acknowledgement; only the event list and rebuild stay here.
   */
  private readonly projection = projectFromClient({
    id: 'rooms.list',
    matrix: this.matrix,
    // A room joining or leaving changes the set of rows, which rebuilds every row.
    events: [ClientEvent.Sync, ClientEvent.Room, RoomEvent.MyMembership],
    rebuild: () => this.refresh(),
    // One sync's events span several tasks; rebuild once per sync, not once per room.
    coalesceMs: 100,
    // Bound by hand because these handlers need the room they name, typing has its own
    // per-Room coalescer and member changes only rebuild the Room list when a DM peer's
    // profile affects its summary. Room Administration owns the member-roster projection.
    bind: (client) => {
      for (const [event, handler] of this.roomListeners)
        client.on(event, handler);
      client.on(RoomEvent.MyMembership, this.typing.onMyMembership);
      client.on(RoomMemberEvent.Typing, this.typing.onTypingChanged);
    },
    unbind: (client) => {
      for (const [event, handler] of this.roomListeners)
        client.off(event, handler);
      client.off(RoomEvent.MyMembership, this.typing.onMyMembership);
      client.off(RoomMemberEvent.Typing, this.typing.onTypingChanged);
    },
    reset: () => {
      this.encryption = new RoomEncryptionFlags();
      this._rooms.set([]);
      this.builtFrom = new Map();
      this.dirtyRooms = new Set();
      this.rebuildAll = true;
      this.builtAtSyncState = null;
      this.builtWithCollator = null;
      this._directRoomIds.set(new Set());
      this.dmPeers = new Set();
      this.typing.reset();
      this.clearCallWatches();
    },
  });

  /** Cold active-Account projection retained by the Room Library session lifetime. */
  runProjection(): Observable<void> {
    return this.projection.run();
  }

  /**
   * Whether Workspace may select this Room. `unconfirmed`: the Account's client is live and
   * the id is well-formed, but the client does not hold the Room (yet) — the Conversation
   * decides (pending before sync, unavailable after). `unavailable`: never navigate here.
   */
  selectionAvailability(
    accountId: string,
    roomId: string,
  ): RoomLibrarySelectionAvailability {
    const client = this.matrix.clientFor(accountId);
    if (!client || !roomId.startsWith('!')) return 'unavailable';
    return client.getRoom(roomId) ? 'available' : 'unconfirmed';
  }

  /**
   * Read the standard Room tags for one exact Account-and-Room selection.
   *
   * Room tags arrive through `/sync`, so the SDK Room is the authoritative local source.
   * `null` means that exact Account or joined Room is unavailable; callers must not
   * substitute a merged sidebar row or an active-Account default.
   */
  organisationFor(
    accountId: string,
    roomId: string,
  ): RoomOrganisationSnapshot | null {
    const room = this.matrix.clientFor(accountId)?.getRoom(roomId);
    if (!room || room.getMyMembership() !== 'join') {
      return null;
    }
    return {
      favourite: room.tags?.['m.favourite'] !== undefined,
      lowPriority: room.tags?.['m.lowpriority'] !== undefined,
    };
  }

  /**
   * Favourite (or unfavourite) a room via the standard `m.favourite` room tag, persisted in
   * account data and synced across devices (interops with Element). Cold; errors reach the
   * subscriber. The post-write {@link refresh} lands the change locally and the
   * `RoomEvent.Tags` listener reconciles the sync echo.
   */
  setFavourite(
    roomId: string,
    favourite: boolean,
    accountId?: string,
  ): Observable<void> {
    return this.setTag(roomId, 'm.favourite', favourite, accountId);
  }

  /**
   * Add or remove the room's `m.lowpriority` tag, on the account that owns the row. Same cold
   * finite shape as {@link setFavourite}. The tag body is empty: Matrix tags carry an optional
   * `order` that Trinity does not use, since ordering within the group comes from the sort mode.
   */
  setLowPriority(
    roomId: string,
    lowPriority: boolean,
    accountId?: string,
  ): Observable<void> {
    return this.setTag(roomId, 'm.lowpriority', lowPriority, accountId);
  }

  /** Persist one standard Matrix room tag and refresh after the SDK accepts the write. */
  private setTag(
    roomId: string,
    tag: 'm.favourite' | 'm.lowpriority',
    enabled: boolean,
    accountId?: string,
  ): Observable<void> {
    return defer(() => {
      const client = this.clientOwning(accountId);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      const write = enabled
        ? client.setRoomTag(roomId, tag, {})
        : client.deleteRoomTag(roomId, tag);
      return from(write).pipe(
        tap(() => {
          this.markDirty(roomId);
          this.refresh();
        }),
        map(() => void 0),
      );
    });
  }

  /**
   * Leave a joined room. Cold. The resulting `RoomEvent.MyMembership` drops the room from
   * {@link rooms} (filtered to `join`), so no explicit refresh is needed; errors reach the
   * subscriber.
   */
  leave(roomId: string, accountId?: string): Observable<void> {
    return defer(() => {
      const client = this.clientOwning(accountId);
      if (!client) {
        return throwError(() => notSignedInError());
      }
      return from(client.leave(roomId)).pipe(map(() => void 0));
    });
  }

  /**
   * The client that owns a row's room: the named account's (mixed-account view, where a row may
   * belong to a non-active account), else the active client. Null when there is none; the
   * caller decides whether that is a silent no-op or an error.
   */
  private clientOwning(accountId?: string): MatrixClient | null {
    if (accountId) {
      return this.matrix.clientFor(accountId);
    }
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }

  /** Mark a room read; see {@link RoomReadState.markRead}. */
  markRead(roomId: string, accountId?: string): Observable<void> {
    return this.readState.markRead(roomId, accountId);
  }

  /** Flag a room to come back to, or clear it; see {@link RoomReadState.setMarkedUnread}. */
  setMarkedUnread(
    roomId: string,
    unread: boolean,
    accountId?: string,
  ): Observable<void> {
    return this.readState.setMarkedUnread(roomId, unread, accountId);
  }

  /** Drop a room's marked-unread flag; see {@link RoomReadState.clearMarkedUnread}. */
  clearMarkedUnread(roomId: string): Observable<void> {
    return this.readState.clearMarkedUnread(roomId);
  }

  /** Create a standalone encrypted room; see {@link RoomCommands.createRoom}. */
  createRoom(options: CreateRoomOptions): Observable<string> {
    return this.commands.createRoom(options);
  }

  /** Create an encrypted Room on one Account; see {@link RoomCommands.createRoomFor}. */
  createRoomFor(
    accountId: string,
    options: CreateRoomOptions,
  ): Observable<string> {
    return this.commands.createRoomFor(accountId, options);
  }

  /**
   * Resolve a room id or alias to a room id: a `!id:hs` resolves immediately, a `#alias:hs` is
   * looked up on the homeserver. Cold. Routes `matrix.to` room permalinks, which may carry
   * either form.
   */
  resolveRoomId(roomIdOrAlias: string): Observable<string> {
    return defer(() => {
      if (roomIdOrAlias.startsWith('!')) {
        return of(roomIdOrAlias);
      }
      if (!this.matrix.isInitialized) {
        return throwError(() => notSignedInError());
      }
      return from(this.matrix.instance.getRoomIdForAlias(roomIdOrAlias)).pipe(
        map((res) => res.room_id),
      );
    });
  }

  /** Open or reuse a direct message; see {@link RoomCommands.createDirectMessage}. */
  createDirectMessage(userId: string): Observable<string> {
    return this.commands.createDirectMessage(userId);
  }

  /** Invite a user to a room or space; see {@link RoomCommands.inviteUser}. */
  inviteUser(
    target: string | RoomLibraryGovernanceKey,
    userId: string,
  ): Observable<void> {
    return this.commands.inviteUser(target, userId);
  }

  /** What an invitee will be able to read; see {@link RoomCommands.inviteHistory}. */
  inviteHistory(
    target: string | RoomLibraryGovernanceKey,
  ): InviteHistory | null {
    return this.commands.inviteHistory(target);
  }

  /**
   * Rebuild the rows of the rooms marked dirty since the last rebuild, or every row when
   * something no single room names changed, and re-sort only when a sort key or the set of
   * rooms changed. A clean row keeps its summary unless its unread count moved: the SDK
   * updates the count from a sync without an event the client re-emits.
   */
  private refresh(): void {
    if (!this.matrix.isInitialized) {
      return;
    }
    const client = this.matrix.instance;
    const accountId = this.matrix.activeUserId() ?? client.getUserId?.() ?? '';
    const collator = this.nameCollator();
    const { ids: direct, userByRoom } = directMapOf(client);
    const syncState = client.getSyncState?.() ?? null;

    const previousRooms = untracked(this._rooms);
    const previous = new Map(
      previousRooms.map((room) => [room.id, room] as const),
    );
    const encryption = this.encryption;
    const crypto = client.getCrypto?.();
    // Spaces are rendered in the server rail, not as channels in the room list.
    const joined = client
      .getRooms()
      .filter((r) => !r.isSpaceRoom() && r.getMyMembership() === 'join');
    const all =
      this.rebuildAll ||
      syncState !== this.builtAtSyncState ||
      collator !== this.builtWithCollator ||
      joined.length !== previous.size ||
      joined.some((room) => !previous.has(room.roomId));
    const build = (room: Room): RoomSummary =>
      reuseUnchanged(
        previous.get(room.roomId),
        this.marks.overlay(
          client,
          buildRoomSummary(
            room,
            accountId,
            userByRoom.get(room.roomId),
            encryption,
            !!crypto,
            this.spoiler,
          ),
        ),
      );

    let rebuilt: Room[];
    let rooms: RoomSummary[];
    if (all) {
      rebuilt = joined;
      rooms = joined
        .map(build)
        .sort((a, b) => compareRoomSummaries(a, b, collator));
      this.builtFrom = new Map();
    } else {
      const byId = new Map(joined.map((room) => [room.roomId, room] as const));
      rebuilt = [];
      let resort = false;
      rooms = previousRooms.map((row) => {
        const room = byId.get(row.id) as Room;
        if (!this.dirtyRooms.has(row.id) && !sdkMovedRow(room, row)) return row;
        rebuilt.push(room);
        const next = build(room);
        resort ||= next !== row && sortKeyChanged(row, next);
        return next;
      });
      if (resort) rooms.sort((a, b) => compareRoomSummaries(a, b, collator));
    }
    this._rooms.set(rooms);
    this.dirtyRooms = new Set();
    this.rebuildAll = false;
    this.builtAtSyncState = syncState;
    this.builtWithCollator = collator;

    const unanswered = joined
      .filter(
        (room) =>
          !room.hasEncryptionStateEvent() && !encryption.answered(room.roomId),
      )
      .map((room) => room.roomId);
    if (unanswered.length > 0) {
      // Any answer can change the row: the lock, or a preview held back until now.
      const rebuild = () => {
        if (this.encryption !== encryption) return;
        for (const roomId of unanswered) this.dirtyRooms.add(roomId);
        this.projection.schedule();
      };
      void encryption
        .refreshAll(crypto, unanswered, rebuild)
        .then((answered) => {
          if (answered > 0) rebuild();
        });
    }
    if (all) this.clearCallWatches();
    const now = Date.now();
    for (const room of rebuilt) {
      this.watchCall(room, now);
      const timeline = room.getLiveTimeline();
      this.builtFrom.set(
        room.roomId,
        timeline.getEvents().length ? timeline : null,
      );
    }
    this._directRoomIds.set(direct);
    this.dmPeers = new Set(userByRoom.values());
  }

  /**
   * A state membership can end by expiry alone, and a sticky one changes or expires in an
   * update only its room emits: neither reaches the client's listeners to rebuild the row.
   */
  private watchCall(room: Room, now: number): void {
    const roomId = room.roomId;
    this.callWatches.get(roomId)?.();
    const rebuild = (): void => this.onRoomChanged(roomId);
    room.on(RoomStickyEventsEvent.Update, rebuild);
    const { nextExpiryMs } = roomCall(room, now);
    const timer =
      nextExpiryMs === null
        ? undefined
        : setTimeout(
            rebuild,
            // setTimeout fires at once past 2**31-1 ms; a clamped timer just rebuilds and re-arms.
            Math.min(nextExpiryMs - now + 1, 2 ** 31 - 1),
          );
    this.callWatches.set(roomId, () => {
      clearTimeout(timer);
      room.off(RoomStickyEventsEvent.Update, rebuild);
    });
  }

  private clearCallWatches(): void {
    for (const stop of this.callWatches.values()) stop();
    this.callWatches.clear();
  }
}

/** Whether `next` sorts by different keys than `previous`; see {@link compareRoomSummaries}. */
function sortKeyChanged(previous: RoomSummary, next: RoomSummary): boolean {
  return (
    previous.favourite !== next.favourite ||
    previous.lowPriority !== next.lowPriority ||
    previous.activityTs !== next.activityTs ||
    previous.name !== next.name
  );
}
