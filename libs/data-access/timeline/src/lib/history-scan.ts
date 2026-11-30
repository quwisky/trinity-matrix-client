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
  readHistoryPage,
  recordOf,
  type HistoryEdit,
  type HistoryPage,
  type HistoryRecord,
} from './history-pages';

export type ScanState = 'idle' | 'scanning' | 'stopped' | 'done' | 'failed';

/** What a scan hands over to be resumed later. */
export interface HeldScan {
  readonly records: readonly HistoryRecord[];
  /** Null when done or never started. */
  readonly resumeToken: string | null;
  readonly done: boolean;
}

/**
 * Reads one room's history backward for search, a page at a time, without adding anything
 * to the room. Undecryptable messages join once their key arrives.
 */
export class HistoryScan {
  private readonly stateSignal = signal<ScanState>('idle');
  private readonly recordsSignal = signal<readonly HistoryRecord[]>([]);
  private readonly unreadableSignal = signal(0);
  private readonly ids = new Set<string>();
  /** Edits whose original is not read yet, by original id. */
  private readonly edits = new Map<string, HistoryEdit>();
  private readonly pending = new Set<MatrixEvent>();
  /** Undefined until the first start reads the live timeline's backward token. */
  private token: string | null | undefined;
  /** Bumped by stop and dispose, so a superseded loop ends. */
  private run = 0;
  private inFlight: Promise<boolean> = Promise.resolve(true);
  private disposed = false;

  readonly state = this.stateSignal.asReadonly();
  readonly records = this.recordsSignal.asReadonly();
  readonly unreadable = this.unreadableSignal.asReadonly();
  readonly scanned: Signal<number> = computed(() => this.records().length);
  readonly reachedTs: Signal<number | null> = computed(() =>
    this.records().reduce<number | null>(
      (oldest, record) =>
        oldest === null ? record.ts : Math.min(oldest, record.ts),
      null,
    ),
  );

  constructor(
    private readonly client: MatrixClient,
    private readonly room: Room,
    seed?: HeldScan,
  ) {
    if (seed) {
      this.recordsSignal.set(seed.records);
      for (const record of seed.records) this.ids.add(record.eventId);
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
    this.unreadableSignal.set(0);
  }

  held(): HeldScan {
    const done = this.state() === 'done';
    return {
      records: this.records(),
      resumeToken: done ? null : (this.token ?? null),
      done,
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
      page = await readHistoryPage(this.client, this.room, token);
    } catch {
      return false;
    }
    if (this.disposed) return true;
    this.token = page.nextToken;
    for (const [target, edit] of page.edits) {
      const known = this.edits.get(target);
      if (!known || known.ts < edit.ts) this.edits.set(target, edit);
    }
    this.add(
      page.records.map((record) =>
        page.bundled.has(record.eventId) ? record : this.edited(record),
      ),
    );
    for (const event of page.pending) {
      this.pending.add(event);
      event.on(MatrixEventEvent.Decrypted, this.onDecrypted);
    }
    this.unreadableSignal.set(this.pending.size);
    return true;
  }

  /** Appends the records whose id is new, as one new array. */
  private add(records: readonly (HistoryRecord | null)[]): void {
    const fresh = records.filter(
      (record): record is HistoryRecord =>
        record !== null && !this.ids.has(record.eventId),
    );
    if (!fresh.length) return;
    for (const record of fresh) this.ids.add(record.eventId);
    this.recordsSignal.update((held) => [...held, ...fresh]);
  }

  private edited(record: HistoryRecord): HistoryRecord {
    const edit = this.edits.get(record.eventId);
    this.edits.delete(record.eventId);
    // Only the sender may edit a message.
    return edit && edit.sender === record.sender
      ? { ...record, body: edit.body }
      : record;
  }

  private readonly onDecrypted = (event: MatrixEvent): void => {
    if (event.isDecryptionFailure() || !this.pending.delete(event)) return;
    event.off(MatrixEventEvent.Decrypted, this.onDecrypted);
    this.unreadableSignal.set(this.pending.size);
    const record = recordOf(this.room, event);
    this.add([
      record && (event.replacingEvent() ? record : this.edited(record)),
    ]);
  };

  // The room emits RoomEvent.Redaction only for an event it holds; scanned ones it does not.
  private readonly onTimeline = (event: MatrixEvent): void => {
    const redacted = event.isRedaction() ? event.getAssociatedId() : undefined;
    if (!redacted || !this.ids.delete(redacted)) return;
    this.recordsSignal.update((held) =>
      held.filter((record) => record.eventId !== redacted),
    );
  };
}
