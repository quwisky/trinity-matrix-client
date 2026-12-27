import { computed, signal, type Signal } from '@angular/core';
import {
  ClientEvent,
  EventTimeline,
  MatrixEventEvent,
  RoomEvent,
  type EventTimelineSet,
  type IRoomTimelineData,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  editKey,
  keepNewer,
  readHistoryPage,
  recordOf,
  withoutText,
  type HistoryPage,
  type HistoryRecord,
} from './history-pages';
import { editTarget, redactionTarget } from './event-target';
import { requestRoomEvent } from './conversation-text-sender.service';
import { checkShields, rowShieldFor } from './shields';

/** Time before a later event of the room asks again for messages that could not be read again. */
const RETRY_MS = 30_000;

export type ScanState = 'idle' | 'scanning' | 'stopped' | 'done' | 'failed';

/** What a scan hands over to be resumed later. */
export interface HeldScan {
  readonly records: readonly HistoryRecord[];
  /** Null when done or never started. */
  readonly resumeToken: string | null;
  /** Reached the room's start. */
  readonly done: boolean;
  /**
   * Back tokens of live timelines that replaced an earlier one: the messages between each and
   * the scanned ones are still unread.
   */
  readonly gaps: readonly string[];
  /** Ids of the messages read that could not be decrypted. */
  readonly unreadableIds: readonly string[];
  /** Ids of the records whose message was edited since and has to be read again. */
  readonly outdated?: readonly string[];
}

/**
 * Reads one room's history backward for search, a page at a time, without adding anything
 * to the room. Once started it also keeps every new live message, and reads back over the
 * gap a replaced live timeline leaves, so a finished scan stays contiguous with the room. A
 * message edited after it was read is read again, and a deleted one is dropped.
 * Undecryptable messages join once their key arrives.
 */
export class HistoryScan {
  private readonly stateSignal = signal<ScanState>('idle');
  private readonly recordsSignal = signal<readonly HistoryRecord[]>([]);
  private readonly unreadableSignal = signal(0);
  private readonly reachedSignal = signal<number | null>(null);
  private readonly ids = new Set<string>();
  /** Edits whose original is not read yet, by {@link editKey}. */
  private readonly edits = new Map<string, MatrixEvent>();
  private readonly pending = new Set<MatrixEvent>();
  /** Ids of {@link pending}: a page or the live timeline can bring the same message again. */
  private readonly pendingIds = new Set<string>();
  /** Unreadable messages whose events are no longer held: a seed's, or those let go. */
  private readonly heldUnreadable: Set<string>;
  /** Undefined until the first start reads the live timeline's backward token; null at the room's start. */
  private token: string | null | undefined;
  /** Ids redactions named: a page in flight may still hold one as it was. */
  private readonly redacted = new Set<string>();
  /** Messages to read again, by id, with the event that made it so. */
  private readonly outdated = new Map<string, string>();
  /** Those of {@link outdated} the server did not bring as they are now, longest ago first. */
  private readonly unread = new Set<string>();
  private unreadAt = 0;
  /** One message is read again at a time, so an older answer never lands last. */
  private rereads: Promise<unknown> = Promise.resolve();
  /** Read before {@link token}: each pages back until it meets a held message. */
  private readonly gaps: string[] = [];
  /** Live messages taken in together, so a burst replaces the records once. */
  private arrivals: MatrixEvent[] = [];
  /** Bumped by stop and dispose, so a superseded loop ends. */
  private run = 0;
  private inFlight: Promise<boolean> = Promise.resolve(true);
  private disposed = false;

  readonly state = this.stateSignal.asReadonly();
  readonly records = this.recordsSignal.asReadonly();
  readonly unreadable = this.unreadableSignal.asReadonly();
  readonly reachedTs = this.reachedSignal.asReadonly();
  readonly scanned: Signal<number> = computed(() => this.records().length);

  constructor(
    private readonly client: MatrixClient,
    private readonly room: Room,
    seed?: HeldScan,
    /** False while a scan must not read on by itself, as while the app is locked. */
    private readonly mayResume: () => boolean = () => true,
  ) {
    this.heldUnreadable = new Set(seed?.unreadableIds);
    this.unreadableSignal.set(this.heldUnreadable.size);
    room.on(RoomEvent.Timeline, this.onTimeline);
    room.on(RoomEvent.TimelineReset, this.onReset);
    room.on(RoomEvent.LocalEchoUpdated, this.onLocalEcho);
    client.on(ClientEvent.Event, this.onSyncEvent);
    if (!seed) return;
    this.add(seed.records);
    for (const id of seed.outdated ?? []) this.outdate(id, id);
    this.token = seed.done ? null : (seed.resumeToken ?? undefined);
    this.gaps.push(...seed.gaps);
    if (this.token === undefined) return;
    const live = room.getLiveTimeline();
    const liveToken = live.getPaginationToken(EventTimeline.BACKWARDS);
    // Held across a time away, the records may no longer reach the live timeline.
    if (
      liveToken &&
      !live.getEvents().some((event) => this.ids.has(event.getId() ?? ''))
    ) {
      this.gaps.push(liveToken);
    }
    this.receive(live.getEvents());
    if (!seed.done) {
      this.stateSignal.set(seed.records.length ? 'stopped' : 'idle');
    } else if (this.gaps.length) {
      this.resume();
    } else {
      this.stateSignal.set('done');
    }
  }

  /** Starts, resumes after stop, or retries after a failure. */
  start(): void {
    const state = this.state();
    if (
      this.disposed ||
      state === 'scanning' ||
      (state === 'done' && !this.gaps.length)
    ) {
      return;
    }
    this.retryUnread(0);
    if (this.token === undefined) {
      const live = this.room.getLiveTimeline();
      this.token = live.getPaginationToken(EventTimeline.BACKWARDS);
      this.receive(live.getEvents());
    }
    void this.loop(++this.run);
  }

  /** Reads a gap a finished scan gained, or leaves it for Continue when it may not. */
  private resume(): void {
    if (this.mayResume()) {
      this.start();
    } else {
      this.stateSignal.set('stopped');
    }
  }

  /** Asks for no further page; one already in flight is still kept. */
  stop(): void {
    this.run++;
    if (this.state() === 'scanning') this.stateSignal.set('stopped');
  }

  /** Stops and lets go of the room and unreadable events; records stay readable. */
  dispose(): void {
    this.stop();
    this.disposed = true;
    for (const id of this.unreadableIds()) this.heldUnreadable.add(id);
    this.room.off(RoomEvent.Timeline, this.onTimeline);
    this.room.off(RoomEvent.TimelineReset, this.onReset);
    this.room.off(RoomEvent.LocalEchoUpdated, this.onLocalEcho);
    this.client.off(ClientEvent.Event, this.onSyncEvent);
    for (const event of this.pending) {
      event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    }
    this.pending.clear();
    this.pendingIds.clear();
    this.edits.clear();
    this.arrivals = [];
  }

  held(): HeldScan {
    return {
      records: this.records(),
      resumeToken: this.token ?? null,
      done: this.token === null,
      gaps: [...this.gaps],
      unreadableIds: [...this.unreadableIds()],
      ...(this.outdated.size && { outdated: [...this.outdated.keys()] }),
    };
  }

  private async loop(run: number): Promise<void> {
    this.stateSignal.set('scanning');
    // One request at a time: a page that stop() left in flight lands first.
    await this.inFlight;
    while (run === this.run) {
      const gap = this.gaps[0];
      const from = gap ?? this.token;
      if (!from) break;
      this.inFlight = this.readPage(from, gap !== undefined);
      if (!(await this.inFlight)) {
        if (run === this.run) this.stateSignal.set('failed');
        return;
      }
    }
    if (run === this.run) this.stateSignal.set('done');
  }

  private async readPage(from: string, gap: boolean): Promise<boolean> {
    let page: HistoryPage;
    try {
      page = await readHistoryPage(this.client, this.room, from, this.edits);
    } catch {
      return false;
    }
    if (this.disposed) return true;
    if (gap) {
      const met = page.records.some((record) => this.ids.has(record.eventId));
      const at = this.gaps.indexOf(from);
      if (met || !page.nextToken) {
        this.gaps.splice(at, 1);
      } else {
        this.gaps[at] = page.nextToken;
      }
    } else {
      this.token = page.nextToken;
    }
    // A stop() that lands while the last page is in flight still ends the scan.
    if (this.token === null && !this.gaps.length) {
      this.stateSignal.set('done');
    }
    for (const id of page.redactedIds) this.forget(id);
    for (const edit of page.edits) this.keepEdit(edit);
    for (const { eventId, sender } of page.records) {
      this.edits.delete(editKey(eventId, sender));
    }
    this.add(page.records);
    for (const event of page.pending) this.wait(event);
    this.countUnreadable();
    return true;
  }

  /** Takes in live messages; one still decrypting or undecryptable waits for its key. */
  private receive(events: readonly MatrixEvent[]): void {
    const readable: MatrixEvent[] = [];
    for (const event of events) {
      // A local echo carries a temporary id; it joins once the server has it.
      if (event.status !== null || event.isRedacted()) continue;
      if (
        event.isBeingDecrypted() ||
        event.shouldAttemptDecryption() ||
        event.isDecryptionFailure()
      ) {
        this.wait(event);
      } else if (editTarget(event)) {
        this.keepEdit(event);
      } else {
        readable.push(event);
      }
    }
    this.addNow(readable);
    this.countUnreadable();
  }

  /** Keeps `edit` for a message not read yet; one already read is read again instead. */
  private keepEdit(edit: MatrixEvent): void {
    const id = edit.getId() ?? '';
    const target = editTarget(edit) ?? '';
    if (this.redacted.has(id)) return;
    if (!this.ids.has(target)) {
      keepNewer(this.edits, edit);
      return;
    }
    const held = this.records().find((record) => record.eventId === target);
    // Any member can send an edit that names the message; only its sender's counts.
    if (held && held.sender === edit.getSender() && held.editId !== id) {
      this.outdate(target, id);
    }
  }

  /**
   * Reads the message `id` again, and hides its text until then: it may be what an edit took
   * out. `cause` is the event that says it now reads differently.
   */
  private outdate(id: string, cause: string): void {
    this.outdated.set(id, cause);
    if (this.ids.has(id)) {
      this.recordsSignal.update((held) =>
        held.map((record) =>
          record.eventId === id ? withoutText(record) : record,
        ),
      );
    }
    // A page in flight may be about to bring the message as it was.
    this.rereads = Promise.all([this.rereads, this.inFlight]).then(() =>
      this.reread(id),
    );
  }

  /** Asks again for what could not be read, unless the last failure is under `wait` ms ago. */
  private retryUnread(wait: number): void {
    if (!this.unread.size || Date.now() - this.unreadAt < wait) return;
    this.unreadAt = Date.now();
    this.rereads = Promise.all([this.rereads, this.inFlight]).then(async () => {
      for (const id of [...this.unread]) {
        await this.reread(id);
        // The server still refuses: the others wait for the next try.
        if (this.unread.has(id)) return;
      }
    });
  }

  private keepUnread(id: string): void {
    this.unread.add(id);
    this.unreadAt = Date.now();
  }

  private async reread(id: string): Promise<void> {
    this.unread.delete(id);
    const cause = this.outdated.get(id);
    if (this.disposed || cause === undefined) return;
    if (!this.ids.has(id)) {
      this.outdated.delete(id);
      return;
    }
    let event: MatrixEvent | undefined;
    try {
      event = await requestRoomEvent(this.client, this.room.roomId, id);
      if (event) await checkShields(this.client, [event]);
    } catch {
      this.keepUnread(id);
      return;
    }
    if (this.disposed) return;
    const latest = event?.replacingEvent();
    if (this.redacted.has(latest?.getId() ?? '')) {
      // The server has not caught up with the edit's deletion.
      this.keepUnread(id);
      return;
    }
    if (latest?.isDecryptionFailure()) {
      // A held scan starts without the edit's id; `forget` finds the message by it.
      if (this.outdated.get(id) === cause) {
        this.outdated.set(id, latest.getId() ?? '');
      }
      this.wait(latest);
      return;
    }
    // Changed again meanwhile: the next reading brings its text.
    if (this.outdated.get(id) !== cause) return;
    this.outdated.delete(id);
    if (event?.isRedacted()) this.forget(id);
    if (!event || !this.ids.has(id)) return;
    const record = recordOf(this.room, event);
    if (!record) return;
    this.recordsSignal.update((held) =>
      held.map((old) => (old.eventId === id ? record : old)),
    );
  }

  /** Drops what a redaction names: a message, or the text a deleted edit gave one. */
  private forget(id: string): void {
    this.redacted.add(id);
    for (const held of this.pending) {
      if (held.getId() === id) this.release(held);
    }
    for (const [key, edit] of this.edits) {
      if (edit.getId() === id) this.edits.delete(key);
    }
    if (this.heldUnreadable.delete(id)) this.countUnreadable();
    if (this.ids.delete(id)) {
      this.recordsSignal.update((held) =>
        held.filter((record) => record.eventId !== id),
      );
      return;
    }
    // One hidden for this edit no longer names it.
    const edited = this.records().find(
      (record) =>
        record.editId === id || this.outdated.get(record.eventId) === id,
    );
    if (edited) this.outdate(edited.eventId, id);
  }

  private wait(event: MatrixEvent): void {
    const id = event.getId() ?? '';
    if (this.pendingIds.has(id) || this.ids.has(id)) return;
    // Held as an event now, it is counted from there.
    this.heldUnreadable.delete(id);
    this.pendingIds.add(id);
    this.pending.add(event);
    event.on(MatrixEventEvent.Decrypted, this.onDecrypted);
  }

  /** Undecryptable edits are held for later but are not unreadable messages. */
  private countUnreadable(): void {
    this.unreadableSignal.set(this.unreadableIds().size);
  }

  private unreadableIds(): Set<string> {
    const ids = new Set(this.heldUnreadable);
    for (const event of this.pending) {
      if (event.isDecryptionFailure() && !editTarget(event)) {
        ids.add(event.getId() ?? '');
      }
    }
    return ids;
  }

  /** Appends messages at once, then marks them when the crypto engine has answered. */
  private addNow(events: readonly MatrixEvent[], edit?: MatrixEvent): void {
    if (!events.length) return;
    const rowShield = rowShieldFor(this.room, true);
    const read = () =>
      events.map((event) => recordOf(this.room, event, edit, rowShield));
    const records = read();
    this.add(records);
    void checkShields(this.client, edit ? [...events, edit] : events).then(
      () => {
        const marked = new Map(
          read().flatMap((record, index) =>
            record && record.shield !== records[index]?.shield
              ? [[record.eventId, record.shield] as const]
              : [],
          ),
        );
        if (this.disposed || !marked.size) return;
        this.recordsSignal.update((held) =>
          held.map((record) => {
            const shield = marked.get(record.eventId);
            return shield ? { ...record, shield } : record;
          }),
        );
      },
    );
  }

  /** Appends the records whose id is new, as one new array. */
  private add(records: readonly (HistoryRecord | null)[]): void {
    const fresh = records
      .filter(
        (record): record is HistoryRecord =>
          record !== null &&
          !this.ids.has(record.eventId) &&
          !this.redacted.has(record.eventId),
      )
      .map((record) => {
        if (!this.redacted.has(record.editId ?? '')) return record;
        this.outdate(record.eventId, record.editId ?? '');
        return withoutText(record);
      });
    if (!fresh.length) return;
    let oldest = this.reachedSignal() ?? Infinity;
    let readable = false;
    for (const record of fresh) {
      this.ids.add(record.eventId);
      readable = this.heldUnreadable.delete(record.eventId) || readable;
      oldest = Math.min(oldest, record.ts);
    }
    if (readable) this.countUnreadable();
    this.reachedSignal.set(oldest);
    this.recordsSignal.update((held) => [...held, ...fresh]);
  }

  private release(event: MatrixEvent): void {
    this.pending.delete(event);
    this.pendingIds.delete(event.getId() ?? '');
    event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    this.countUnreadable();
  }

  /** Live messages arrive one event at a time; a sync burst is taken in as one. */
  private arrive(event: MatrixEvent): void {
    if (this.token === undefined || this.disposed) return;
    if (!this.arrivals.length) {
      queueMicrotask(() => {
        const events = this.arrivals;
        this.arrivals = [];
        if (!this.disposed) this.receive(events);
      });
    }
    this.arrivals.push(event);
  }

  private readonly onDecrypted = (event: MatrixEvent): void => {
    if (!this.pending.has(event)) return;
    if (event.isDecryptionFailure()) {
      this.countUnreadable();
      return;
    }
    this.release(event);
    if (editTarget(event)) {
      this.keepEdit(event);
      return;
    }
    const key = editKey(event.getId(), event.getSender());
    const edit = this.edits.get(key);
    this.edits.delete(key);
    this.addNow([event], edit);
  };

  // Not a redaction: this has the person's own before the server accepts it, see `onSyncEvent`.
  private readonly onTimeline = (
    event: MatrixEvent,
    _room: Room | undefined,
    toStartOfTimeline: boolean | undefined,
    _removed: boolean,
    data: IRoomTimelineData,
  ): void => {
    // Threads re-emit here too; their timelines also take in old replies as live.
    if (
      !event.isRedaction() &&
      !toStartOfTimeline &&
      data.liveEvent &&
      data.timeline.getTimelineSet() === this.room.getUnfilteredTimelineSet()
    ) {
      this.arrive(event);
    }
  };

  // A redaction or an edit of an event the room does not hold, as most scanned ones, joins no
  // timeline: only this names it.
  private readonly onSyncEvent = (event: MatrixEvent): void => {
    if (event.getRoomId() !== this.room.roomId) return;
    this.retryUnread(RETRY_MS);
    const redacted = redactionTarget(event);
    if (redacted) {
      this.forget(redacted);
      return;
    }
    const edited = editTarget(event);
    if (!edited || this.token === undefined) return;
    if (this.ids.has(edited)) {
      this.keepEdit(event);
      return;
    }
    if (event.getClearContent() || !event.isEncrypted()) {
      this.keepEdit(event);
    } else {
      this.wait(event);
      void this.client.decryptEventIfNeeded(event).catch(() => undefined);
    }
    // A page in flight may bring the message as it was, with an earlier edit.
    this.outdate(edited, event.getId() ?? '');
  };

  private readonly onLocalEcho = (event: MatrixEvent): void => {
    if (event.status === null) this.arrive(event);
  };

  /** A gappy sync replaced the live timeline: what fell between it and the records is unread. */
  private readonly onReset = (
    _room: Room | undefined,
    timelineSet: EventTimelineSet,
  ): void => {
    if (
      this.token === undefined ||
      this.disposed ||
      timelineSet !== this.room.getUnfilteredTimelineSet()
    ) {
      return;
    }
    const live = this.room.getLiveTimeline();
    const token = live.getPaginationToken(EventTimeline.BACKWARDS);
    this.receive(live.getEvents());
    if (!token) return;
    this.gaps.push(token);
    if (this.state() === 'done') this.resume();
  };
}
