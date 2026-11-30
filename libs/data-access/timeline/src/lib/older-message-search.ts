import {
  ApplicationRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
} from '@trinity/runtime/preferences';
import type { MatrixClient } from 'matrix-js-sdk';
import type { ConversationKey } from './conversation-messages';
import type { HeldScan, HistoryScan } from './history-scan';
import { loadHistoryScan } from './load-history-scan';
import { loadScannedHistoryStore } from './load-scanned-history-store';
import type { ScannedHistoryStore } from './scanned-history.store';
import { SEARCH_MEMORY_LOCKED } from './search-memory-locked.token';
import { SEARCH_MEMORY_PREFERENCE } from './search-memory.preference';

/**
 * One conversation's history scan for search. The scan and the held-scan store hold message
 * text, so both load on demand; what is still loading at a release or re-attach lands nowhere.
 */
export class OlderMessageScan {
  // The root one: a released conversation's injector is destroyed before the store loads.
  private readonly injector = inject(ApplicationRef).injector;
  private readonly mode = inject(PreferenceStoreService).stateFor(
    SEARCH_MEMORY_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  );
  // Optional: only the application provides it, and it reads App lock.
  private readonly locked = inject(SEARCH_MEMORY_LOCKED, { optional: true });
  private readonly scanSignal = signal<HistoryScan | null>(null);
  private readonly waitingSignal = signal<'idle' | 'scanning' | 'failed'>(
    'idle',
  );
  private key: ConversationKey | null = null;
  private client: MatrixClient | null = null;
  private store: ScannedHistoryStore | null = null;
  /** Bumped by attach and release, so work an earlier one began lands nowhere. */
  private generation = 0;
  /** What the store held for this conversation, taken once per attach. */
  private held: Promise<HeldScan | null> = Promise.resolve(null);
  private created: Promise<void> | null = null;
  private wantStart = false;

  readonly scan = this.scanSignal.asReadonly();
  /** The state before a scan exists: `scanning` while its code loads after a start. */
  readonly waiting = this.waitingSignal.asReadonly();

  constructor() {
    effect(() => {
      if (this.locked?.()) untracked(() => this.stop());
    });
  }

  attach(key: ConversationKey, client: MatrixClient): void {
    if (
      this.client === client &&
      this.key?.accountId === key.accountId &&
      this.key.roomId === key.roomId
    ) {
      return;
    }
    this.release();
    this.key = key;
    this.client = client;
    if (untracked(this.mode).value !== 'session') return;
    const generation = this.generation;
    this.held = this.loadStore()
      .then((store) =>
        generation === this.generation
          ? store.take(key.accountId, key.roomId)
          : null,
      )
      .catch(() => null);
    void this.held.then((held) => {
      if (held && generation === this.generation) {
        this.create().catch(() => undefined);
      }
    });
  }

  start(): void {
    if (this.isLocked()) return;
    const scan = this.scan();
    if (scan) {
      scan.start();
      return;
    }
    if (!this.key || this.waiting() === 'scanning') return;
    this.wantStart = true;
    this.waitingSignal.set('scanning');
    const generation = this.generation;
    this.create().catch(() => {
      if (generation === this.generation) this.waitingSignal.set('failed');
    });
  }

  stop(): void {
    this.wantStart = false;
    this.scan()?.stop();
    if (this.waiting() === 'scanning') this.waitingSignal.set('idle');
  }

  /** Disposes the scan and hands what it read to the store, which keeps it if the user chose. */
  release(): void {
    const key = this.key;
    const scan = this.scan();
    const held = this.held;
    this.generation++;
    this.key = null;
    this.client = null;
    this.created = null;
    this.wantStart = false;
    this.held = Promise.resolve(null);
    this.scanSignal.set(null);
    this.waitingSignal.set('idle');
    if (!key) return;
    if (scan) {
      scan.dispose();
      this.handOver(key, scan.held());
    } else {
      // Taken from the store but no scan was built from it yet.
      void held.then((taken) => taken && this.handOver(key, taken));
    }
  }

  private create(): Promise<void> {
    const { key, client } = this;
    if (!key || !client) return Promise.resolve();
    const generation = this.generation;
    this.created ??= Promise.all([loadHistoryScan(), this.held]).then(
      ([HistoryScan, held]) => {
        if (generation !== this.generation) return;
        this.waitingSignal.set('idle');
        const room = client.getRoom(key.roomId);
        if (!room) {
          this.created = null;
          return;
        }
        const scan = new HistoryScan(
          client,
          room,
          held ?? undefined,
          () => !this.isLocked(),
        );
        this.scanSignal.set(scan);
        if (this.wantStart) scan.start();
      },
      (error: unknown) => {
        if (generation === this.generation) this.created = null;
        throw error;
      },
    );
    return this.created;
  }

  private isLocked(): boolean {
    return !!this.locked && untracked(this.locked);
  }

  private handOver(key: ConversationKey, held: HeldScan): void {
    if (this.store) {
      this.store.hold(key.accountId, key.roomId, held);
    } else if (untracked(this.mode).value === 'session') {
      void this.loadStore()
        .then((store) => store.hold(key.accountId, key.roomId, held))
        .catch(() => undefined);
    }
  }

  private async loadStore(): Promise<ScannedHistoryStore> {
    const type = await loadScannedHistoryStore();
    return (this.store ??= this.injector.get(type));
  }
}
