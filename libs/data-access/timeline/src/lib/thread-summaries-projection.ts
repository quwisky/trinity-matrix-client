import { computed, effect, inject, signal, untracked } from '@angular/core';
import {
  MatrixEventEvent,
  RoomEvent,
  RoomStateEvent,
  ThreadEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomMember,
  type RoomState,
} from 'matrix-js-sdk';
import { RoomEncryptionFlags } from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import { checkShields, rowShieldFor, shieldChanges } from './shields';
import type { ThreadSummary } from './conversation-threads';
import { summaryFor, threadSummaryRevision } from './thread-summary';

/**
 * A room's thread summaries, by thread-root event id, for {@link ThreadsService}: the main
 * timeline's thread indicators and the threads-list panel. Bound to one room on one Account
 * client with {@link attach}; a summary is rebuilt only when its thread changed.
 */
export class ThreadSummariesProjection {
  private readonly spoiler = inject(SPOILER_LABEL);
  private readonly _summaries = signal<Record<string, ThreadSummary>>({});
  /** Thread summaries for the active room, keyed by thread-root event id. */
  readonly summaries = this._summaries.asReadonly();

  /**
   * The active room's threads as a flat list, newest activity first (drives the threads-list
   * panel); derived from {@link summaries}.
   */
  readonly threadList = computed<ThreadSummary[]>(() =>
    Object.values(this._summaries()).sort(
      (a, b) =>
        b.latestActivityTs - a.latestActivityTs ||
        a.rootEventId.localeCompare(b.rootEventId),
    ),
  );

  /**
   * The exact Account client {@link attach} bound; re-reading a mutable active pointer on
   * close would detach from the new client and leak this listener on the old one.
   */
  private summariesClient: MatrixClient | null = null;
  private summariesRoom: Room | null = null;
  private summariesRoomId: string | null = null;
  /** Whether the summaries' room counts as encrypted: its state, or else its crypto store. */
  private summariesEncryption = new RoomEncryptionFlags();

  // Per-thread summary cache by thread-root id: the summary plus a `rev` fingerprint of
  // everything {@link summaryFor} reads (see {@link threadSummaryRevision}). A summary is
  // rebuilt only when its fingerprint changes, so a message in one thread doesn't rebuild
  // the others and unchanged thread-root rows keep their identity.
  private readonly summaryCache = new Map<
    string,
    { rev: string; summary: ThreadSummary }
  >();

  private readonly onSummariesChanged = (): void => this.refreshSummaries();
  private readonly onSummaryEventChanged = (event: MatrixEvent): void => {
    if (event.getRoomId() === this.summariesRoomId) {
      this.refreshSummaries();
    }
  };
  // A summary renders participant and root/latest sender names + avatars resolved from
  // membership, which can arrive (lazy loading) or change later. The revision deliberately
  // does NOT walk participant avatars (a member scan on every refresh), so drop the
  // summaries the changed member takes part in and let refreshSummaries rebuild just those.
  // The cached participant list is the gate: an unreferenced member matches nothing.
  private readonly onSummariesMember = (
    _event: MatrixEvent,
    _state: RoomState,
    member: RoomMember,
  ): void => {
    if (member.roomId !== this.summariesRoomId) {
      return;
    }
    let invalidated = false;
    for (const [id, entry] of this.summaryCache) {
      if (entry.summary.participants.some((p) => p.id === member.userId)) {
        this.summaryCache.delete(id);
        invalidated = true;
      }
    }
    if (invalidated) {
      this.refreshSummaries();
    }
  };

  constructor() {
    effect(() => {
      shieldChanges();
      untracked(this.onSummariesChanged);
    });
  }

  /** The exact Account client {@link attach} bound, or null. */
  get client(): MatrixClient | null {
    return this.summariesClient;
  }

  /** The room whose threads are projected, or null. */
  get room(): Room | null {
    return this.summariesRoom;
  }

  get roomId(): string | null {
    return this.summariesRoomId;
  }

  resources(): { listenerCount: number; retainedBytes: number } {
    const summaryListeners = this.summariesRoom ? 7 : 0;
    const summaryClientListeners = this.summariesClient ? 2 : 0;
    return {
      listenerCount: summaryListeners + summaryClientListeners,
      retainedBytes: Object.keys(this._summaries()).length * 8,
    };
  }

  /** Start projecting `room`'s thread summaries; attaches live + decryption listeners. */
  attach(roomId: string, room: Room, client: MatrixClient): void {
    this.summariesRoomId = roomId;
    this.summariesRoom = room;
    this.summariesClient = client;
    this.summariesEncryption = new RoomEncryptionFlags();
    void this.summariesEncryption
      .refresh(client.getCrypto?.(), room.roomId)
      .then((encrypted) => {
        if (encrypted && this.summariesRoom === room) this.refreshSummaries();
      });
    // The room re-emits its threads' Update/NewReply + Timeline, so listening at
    // the room level covers new threads, new replies, and reply-count changes.
    room.on(ThreadEvent.New, this.onSummariesChanged);
    room.on(ThreadEvent.Update, this.onSummariesChanged);
    room.on(ThreadEvent.NewReply, this.onSummariesChanged);
    room.on(RoomEvent.Timeline, this.onSummariesChanged);
    // Per-thread unread badges: UnreadNotifications fires when a thread's counts
    // change, and Receipt fires when our (or another) read receipt clears them.
    room.on(RoomEvent.UnreadNotifications, this.onSummariesChanged);
    room.on(RoomEvent.Receipt, this.onSummariesChanged);
    // Participant names/avatars resolve from membership, which can load/change late.
    room.on(RoomStateEvent.Members, this.onSummariesMember);
    client.on(MatrixEventEvent.Decrypted, this.onSummaryEventChanged);
    // Which edit a message resolves to can change with no new event: a cancelled echo.
    client.on(MatrixEventEvent.Replaced, this.onSummaryEventChanged);
    this.refreshSummaries();
  }

  /** Detach summary listeners and clear the summaries map. */
  close(): void {
    const room = this.summariesRoom;
    if (room) {
      room.off(ThreadEvent.New, this.onSummariesChanged);
      room.off(ThreadEvent.Update, this.onSummariesChanged);
      room.off(ThreadEvent.NewReply, this.onSummariesChanged);
      room.off(RoomEvent.Timeline, this.onSummariesChanged);
      room.off(RoomEvent.UnreadNotifications, this.onSummariesChanged);
      room.off(RoomEvent.Receipt, this.onSummariesChanged);
      room.off(RoomStateEvent.Members, this.onSummariesMember);
    }
    // Detach from the exact Account client attach() bound.
    this.summariesClient?.off(
      MatrixEventEvent.Decrypted,
      this.onSummaryEventChanged,
    );
    this.summariesClient?.off(
      MatrixEventEvent.Replaced,
      this.onSummaryEventChanged,
    );
    this.summariesClient = null;
    this.summariesRoom = null;
    this.summariesRoomId = null;
    this.summaryCache.clear();
    this._summaries.set({});
  }

  private refreshSummaries(): void {
    const room = this.summariesRoom;
    if (!room) {
      return;
    }
    const client = this.summariesClient;
    if (!client) return;
    const summaries: Record<string, ThreadSummary> = {};
    const seen = new Set<string>();
    const encrypted = this.summariesEncryption.isEncrypted(room);
    const rowShield = rowShieldFor(room, encrypted);
    for (const thread of room.getThreads()) {
      const id = thread.id;
      seen.add(id);
      // Reuse the cached summary (preserving its identity) unless this thread's
      // fingerprint changed; only the affected thread is rebuilt + merged in.
      const rev = `${threadSummaryRevision(room, thread)}\x1f${encrypted}`;
      const cached = this.summaryCache.get(id);
      if (cached && cached.rev === rev) {
        summaries[id] = cached.summary;
        continue;
      }
      const summary = summaryFor(client, room, thread, rowShield, this.spoiler);
      this.summaryCache.set(id, { rev, summary });
      summaries[id] = summary;
    }
    // Drop cache entries for threads no longer present.
    for (const id of [...this.summaryCache.keys()]) {
      if (!seen.has(id)) {
        this.summaryCache.delete(id);
      }
    }
    this._summaries.set(summaries);
    void checkShields(
      client,
      room
        .getThreads()
        .flatMap((thread) => [thread.rootEvent, thread.replyToEvent])
        .filter((event): event is MatrixEvent => !!event),
    );
  }
}
