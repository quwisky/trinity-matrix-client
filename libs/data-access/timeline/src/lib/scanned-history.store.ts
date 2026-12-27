import { Injectable, effect, inject, untracked } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
} from '@trinity/runtime/preferences';
import {
  ClientEvent,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
// Through the barrel, as `conversation-context.controller` does: importing startup modules
// directly splits the startup chunks, which grows the startup bundle.
import { SEARCH_MEMORY_LOCKED, SEARCH_MEMORY_PREFERENCE } from '../index';
import { editTarget, redactionTarget } from './event-target';
import { withoutText } from './history-pages';
import type { HeldScan } from './history-scan';

interface AccountScans {
  /** The client the scans were read with: another one for the account drops them. */
  readonly client: MatrixClient;
  readonly rooms: Map<string, HeldScan>;
  /** Keeps up with deletions and edits; listens while the account holds a scan. */
  readonly onEvent: (event: MatrixEvent) => void;
}

/**
 * Keeps released rooms' scanned history in memory when the user chose to, never on disk.
 * Load it with `loadScannedHistoryStore`: it holds message text, so it stays out of startup.
 */
@Injectable({ providedIn: 'root' })
export class ScannedHistoryStore {
  private readonly matrix = inject(MatrixClientService);
  private readonly mode = inject(PreferenceStoreService).stateFor(
    SEARCH_MEMORY_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  );
  private readonly locked = inject(SEARCH_MEMORY_LOCKED);
  private readonly accounts = new Map<string, AccountScans>();

  constructor() {
    effect(() => {
      if (this.mode().value === 'room-open' || this.locked()) {
        this.clearAll();
      }
    });
    effect(() => {
      this.matrix.accountIds();
      untracked(() => {
        for (const [accountId, { client }] of this.accounts) {
          if (this.matrix.clientFor(accountId) !== client) {
            this.clearAccount(accountId);
          }
        }
      });
    });
  }

  hold(accountId: string, roomId: string, scan: HeldScan): void {
    const client = this.matrix.clientFor(accountId);
    // Without a client the account is gone, and no later change would clear it.
    if (
      !client ||
      untracked(this.mode).value !== 'session' ||
      untracked(this.locked)
    ) {
      return;
    }
    let account = this.accounts.get(accountId);
    if (account?.client !== client) {
      this.clearAccount(accountId);
      const rooms = new Map<string, HeldScan>();
      account = { client, rooms, onEvent: (event) => follow(rooms, event) };
      // Not `RoomEvent.Timeline`: one for an event the room does not hold joins no timeline.
      client.on(ClientEvent.Event, account.onEvent);
      this.accounts.set(accountId, account);
    }
    account.rooms.set(roomId, scan);
  }

  /** The held scan, handed over once; nothing while locked. */
  take(accountId: string, roomId: string): HeldScan | null {
    if (untracked(this.locked)) return null;
    const rooms = this.accounts.get(accountId)?.rooms;
    const scan = rooms?.get(roomId) ?? null;
    rooms?.delete(roomId);
    if (rooms?.size === 0) this.clearAccount(accountId);
    return scan;
  }

  clearAccount(accountId: string): void {
    const account = this.accounts.get(accountId);
    account?.client.off(ClientEvent.Event, account.onEvent);
    this.accounts.delete(accountId);
  }

  clearAll(): void {
    for (const accountId of [...this.accounts.keys()]) {
      this.clearAccount(accountId);
    }
  }
}

/** Drops a deleted message or edit from its room's scan, and notes one to read again. */
function follow(rooms: Map<string, HeldScan>, event: MatrixEvent): void {
  const roomId = event.getRoomId() ?? '';
  const held = rooms.get(roomId);
  const redacted = redactionTarget(event);
  const target = redacted ?? editTarget(event);
  if (!held || !target) return;
  const found = held.records.find(
    (record) =>
      record.eventId === target || (redacted && record.editId === target),
  );
  // Any member can send an edit that names the message; only its sender's counts.
  if (!found || (!redacted && found.sender !== event.getSender())) return;
  if (redacted === found.eventId) {
    rooms.set(roomId, {
      ...held,
      records: held.records.filter((record) => record !== found),
    });
    return;
  }
  rooms.set(roomId, {
    ...held,
    records: redacted
      ? held.records.map((record) =>
          record === found ? withoutText(record) : record,
        )
      : held.records,
    outdated: [...new Set([...(held.outdated ?? []), found.eventId])],
  });
}
