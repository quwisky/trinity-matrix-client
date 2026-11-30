import { computed, signal, type Signal } from '@angular/core';
import {
  EventTimeline,
  MatrixEventEvent,
  RoomEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  editTarget,
  keepNewer,
  readHistoryPage,
  recordOf,
  type HistoryPage,
  type HistoryRecord,
} from './history-pages';

export type ScanState = 'idle' | 'scanning' | 'stopped' | 'done' | 'failed';

/** What a scan hands over to be resumed later. */
export interface HeldScan {
  readonly records: readonly HistoryRecord[];
  /** Null when done or never started. */
  readonly resumeToken: string | null;
  /** Reached the room's start. */
  readonly done: boolean;
  /** Messages read that could not be decrypted. */
  readonly unreadable: number;
}

/**
 * Reads one room's history backward for search, a page at a time, without adding anything
 * to the room. Undecryptable messages join once their key arrives.
 */
export class HistoryScan {
  private readonly stateSignal = signal<ScanState>('idle');
  private readonly recordsSignal = signal<readonly HistoryRecord[]>([]);
  private readonly unreadableSignal = signal(0);
  private readonly reachedSignal = signal<number | null>(null);
  private readonly ids = new Set<string>();
  /** Edits whose original is not read yet, by original id. */
  private readonly edits = new Map<string, MatrixEvent>();
  private readonly pending = new Set<MatrixEvent>();
  /** Unreadable messages a seed counted; their events are no longer held. */
  private readonly seedUnreadable: number;
  /** Undefined until the first start reads the live timeline's backward token; null at the room's start. */
  private token: string | null | undefined;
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
  ) {
    this.seedUnreadable = seed?.unreadable ?? 0;
    this.unreadableSignal.set(this.seedUnreadable);
    if (seed) {
      this.add(seed.records);
      this.token = seed.done ? null : (seed.resumeToken ?? undefined);
      if (seed.done) this.stateSignal.set('done');
    }
    room.on(RoomEvent.Timeline, this.onTimeline);
  }

  /** Starts, resumes after stop, or retries after a failure. */
  start(): void {
    const state = this.state();
    if (this.disposed || state === 'scanning' || state === 'done') return;
    if (this.token === undefined) {
      this.token = this.room
        .getLiveTimeline()
        .getPaginationToken(EventTimeline.BACKWARDS);
      this.add(
        this.room
          .getLiveTimeline()
          .getEvents()
          .map((event) => recordOf(this.room, event)),
      );
    }
    void this.loop(++this.run);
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
    this.room.off(RoomEvent.Timeline, this.onTimeline);
    for (const event of this.pending) {
      event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    }
    this.pending.clear();
    this.edits.clear();
  }

  held(): HeldScan {
    return {
      records: this.records(),
      resumeToken: this.token ?? null,
      done: this.token === null,
      unreadable: this.unreadable(),
    };
  }

  private async loop(run: number): Promise<void> {
    this.stateSignal.set('scanning');
    // One request at a time: a page that stop() left in flight lands first.
    await this.inFlight;
    while (run === this.run && this.token) {
      this.inFlight = this.readPage(this.token);
      if (!(await this.inFlight)) {
        if (run === this.run) this.stateSignal.set('failed');
        return;
      }
    }
    if (run === this.run) this.stateSignal.set('done');
  }

  private async readPage(token: string): Promise<boolean> {
    let page: HistoryPage;
    try {
      page = await readHistoryPage(this.client, this.room, token, this.edits);
    } catch {
      return false;
    }
    if (this.disposed) return true;
    this.token = page.nextToken;
    // A stop() that lands while the last page is in flight still ends the scan.
    if (this.token === null) this.stateSignal.set('done');
    for (const edit of page.edits.values()) keepNewer(this.edits, edit);
    for (const record of page.records) this.edits.delete(record.eventId);
    this.add(page.records);
    for (const event of page.pending) {
      this.pending.add(event);
      event.on(MatrixEventEvent.Decrypted, this.onDecrypted);
    }
    this.countUnreadable();
    return true;
  }

  /** Undecryptable edits are held for later but are not unreadable messages. */
  private countUnreadable(): void {
    let messages = 0;
    for (const event of this.pending) if (!editTarget(event)) messages++;
    this.unreadableSignal.set(this.seedUnreadable + messages);
  }

  /** Appends the records whose id is new, as one new array. */
  private add(records: readonly (HistoryRecord | null)[]): void {
    const fresh = records.filter(
      (record): record is HistoryRecord =>
        record !== null && !this.ids.has(record.eventId),
    );
    if (!fresh.length) return;
    let oldest = this.reachedSignal() ?? Infinity;
    for (const record of fresh) {
      this.ids.add(record.eventId);
      oldest = Math.min(oldest, record.ts);
    }
    this.reachedSignal.set(oldest);
    this.recordsSignal.update((held) => [...held, ...fresh]);
  }

  private release(event: MatrixEvent): void {
    this.pending.delete(event);
    event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    this.countUnreadable();
  }

  private readonly onDecrypted = (event: MatrixEvent): void => {
    if (event.isDecryptionFailure() || !this.pending.has(event)) return;
    this.release(event);
    if (editTarget(event)) {
      keepNewer(this.edits, event);
      return;
    }
    const id = event.getId() ?? '';
    const edit = this.edits.get(id);
    this.edits.delete(id);
    this.add([recordOf(this.room, event, edit)]);
  };

  // The room emits RoomEvent.Redaction only for an event it holds; scanned ones it does not.
  private readonly onTimeline = (event: MatrixEvent): void => {
    const redacted = event.isRedaction() ? event.getAssociatedId() : undefined;
    if (!redacted) return;
    for (const held of this.pending) {
      if (held.getId() === redacted) this.release(held);
    }
    if (!this.ids.delete(redacted)) return;
    this.recordsSignal.update((held) =>
      held.filter((record) => record.eventId !== redacted),
    );
  };
}
