import { Injectable, inject } from '@angular/core';
import {
  Direction,
  EventType,
  HTTPError,
  MatrixEvent,
  MatrixEventEvent,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import { Observable, defer, throwError } from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { isDisplayableMessage, validReplacement } from '@trinity/util/matrix';
import type { ConversationKey } from './conversation-messages';
import {
  decryptBundledEdits,
  editTarget,
  fetchHistoryEvents,
  isReaction,
  keepNewer,
  type HistoryEvents,
} from './history-pages';

/**
 * The most messages one export holds: they are all in memory until the file is written. A
 * longer room is exported from its newest message back to this many.
 */
export const EXPORT_MESSAGE_LIMIT = 50_000;

export type ExportRange =
  | { readonly kind: 'all' }
  /** Messages sent at or after `ts` (epoch ms). */
  | { readonly kind: 'since'; readonly ts: number }
  /** The newest `count` messages. */
  | { readonly kind: 'last'; readonly count: number };

/** How the export waits; a test shortens it. */
export interface ExportTiming {
  /** Keys can arrive after a page is read: how long with none arriving ends the wait. */
  readonly decryptQuietMs: number;
  /** Before the first retry of a failed page; doubled for each further one. */
  readonly retryMs: number;
}

const DEFAULT_TIMING: ExportTiming = { decryptQuietMs: 5000, retryMs: 1000 };
const PAGE_RETRIES = 3;

export interface ExportedMessage {
  readonly eventId: string;
  readonly sender: string;
  /** The sender's display name in the room now; null when they have none. */
  readonly senderName: string | null;
  readonly ts: number;
  /** The decrypted event type; `m.room.encrypted` when it is not known. */
  readonly type: string;
  /**
   * `deleted-event` is a deleted encrypted event: deletion leaves nothing that says whether
   * it was a message, a reaction or an edit.
   */
  readonly state:
    'sent' | 'edited' | 'redacted' | 'deleted-event' | 'undecryptable';
  /**
   * Decrypted, with the newest valid edit applied and without the address and key of an
   * attachment; null when deleted or undecryptable.
   */
  readonly content: Readonly<Record<string, unknown>> | null;
}

export type ExportStep =
  | { readonly kind: 'progress'; readonly messages: number }
  /** Every page is read; `pending` messages still wait for a key. */
  | { readonly kind: 'decrypting'; readonly pending: number }
  | {
      readonly kind: 'done';
      /** Oldest first. */
      readonly messages: readonly ExportedMessage[];
      /** The room holds more messages in the range than {@link EXPORT_MESSAGE_LIMIT}. */
      readonly truncated: boolean;
    };

/** An encrypted attachment's `file` holds its key: whoever has it can fetch and read the file. */
function withoutMediaSources(
  content: Record<string, unknown>,
): Record<string, unknown> {
  const { file: _file, url: _url, info, ...kept } = content;
  if (typeof info !== 'object' || info === null) {
    return info === undefined ? kept : { ...kept, info };
  }
  const {
    thumbnail_file: _thumbnailFile,
    thumbnail_url: _thumbnailUrl,
    ...keptInfo
  } = info as Record<string, unknown>;
  return { ...kept, info: keptInfo };
}

function exportedMessage(
  room: Room,
  event: MatrixEvent,
  edit: MatrixEvent | undefined,
): ExportedMessage | null {
  const undecryptable = event.isDecryptionFailure() && !event.isRedacted();
  if (!undecryptable && !isDisplayableMessage(event)) return null;
  const sender = event.getSender() ?? '';
  const identity = {
    eventId: event.getId() ?? '',
    sender,
    senderName: room.getMember(sender)?.rawDisplayName ?? null,
    ts: event.getTs(),
  };
  if (undecryptable || event.isRedacted()) {
    const wireType = event.getWireType();
    return {
      ...identity,
      type: wireType,
      state: undecryptable
        ? 'undecryptable'
        : wireType === EventType.RoomMessageEncrypted
          ? 'deleted-event'
          : 'redacted',
      content: null,
    };
  }
  const replacement =
    validReplacement(event) ?? (edit && validReplacement(event, edit));
  return {
    ...identity,
    type: event.getType(),
    state: replacement ? 'edited' : 'sent',
    content: withoutMediaSources(
      replacement
        ? (replacement.getOriginalContent()['m.new_content'] as Record<
            string,
            unknown
          >)
        : event.getOriginalContent(),
    ),
  };
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** One page, read again after a failure that may pass: the network, a 429 or a 5xx. */
async function fetchPage(
  client: MatrixClient,
  roomId: string,
  token: string | null,
  retryMs: number,
  cancelled: () => boolean,
): Promise<HistoryEvents> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchHistoryEvents(
        client,
        roomId,
        token,
        Direction.Backward,
      );
    } catch (error) {
      const status = error instanceof HTTPError ? error.httpStatus : undefined;
      const mayPass = status === undefined || status === 429 || status >= 500;
      if (!mayPass || attempt === PAGE_RETRIES || cancelled()) throw error;
      const asked = error instanceof HTTPError ? error.getRetryAfterMs() : null;
      await sleep(asked ?? retryMs * 2 ** attempt);
      if (cancelled()) throw error;
    }
  }
}

/**
 * Resolves once every one of `events` is decrypted or none has been for `quietMs`: the SDK
 * tries an event again when its key arrives, as one from key backup does after the first
 * failure. Returns the call that ends the wait early.
 */
function waitForKeys(
  events: readonly MatrixEvent[],
  quietMs: number,
  onPending: (pending: number) => void,
  done: () => void,
): () => void {
  const pending = new Set(events.filter((e) => e.isDecryptionFailure()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (): void => {
    clearTimeout(timer);
    for (const event of pending) {
      event.off(MatrixEventEvent.Decrypted, onDecrypted);
    }
    pending.clear();
    done();
  };
  const rest = (): void => {
    clearTimeout(timer);
    if (pending.size) {
      onPending(pending.size);
      timer = setTimeout(finish, quietMs);
    } else {
      finish();
    }
  };
  function onDecrypted(event: MatrixEvent): void {
    if (event.isDecryptionFailure() || !pending.delete(event)) return;
    event.off(MatrixEventEvent.Decrypted, onDecrypted);
    rest();
  }
  for (const event of pending) {
    event.on(MatrixEventEvent.Decrypted, onDecrypted);
  }
  rest();
  return finish;
}

/**
 * Reads `room`'s messages in `range` from the server, newest page first, without adding
 * anything to the room. Cold: each subscription reads again, and unsubscribing asks for no
 * further page and ends the wait for keys. Reactions and state events are left out; an edit
 * is applied to its message.
 */
export function exportHistory(
  client: MatrixClient,
  room: Room,
  range: ExportRange,
  timing: ExportTiming = DEFAULT_TIMING,
): Observable<ExportStep> {
  return new Observable((subscriber) => {
    const limit =
      range.kind === 'last'
        ? Math.min(range.count, EXPORT_MESSAGE_LIMIT)
        : EXPORT_MESSAGE_LIMIT;
    const since = range.kind === 'since' ? range.ts : -Infinity;
    const cancelled = (): boolean => subscriber.closed;
    const read = async (): Promise<void> => {
      /** Newest first. An event is held while it, or an edit of it, may still decrypt. */
      const slots: (ExportedMessage | MatrixEvent)[] = [];
      /** Edits met before the message they replace, by that message's id. */
      const edits = new Map<string, MatrixEvent>();
      const undecryptedEdits: MatrixEvent[] = [];
      const editAwaited = new Set<string>();
      /** What counts toward the newest N: not a deleted event of unknown kind. */
      let counted = 0;
      let token: string | null = null;
      let pastStart = false;
      do {
        const page = await fetchPage(
          client,
          room.roomId,
          token,
          timing.retryMs,
          cancelled,
        );
        await decryptBundledEdits(client, page.events);
        if (cancelled()) return;
        // Timestamps are each server's own, so one old one does not mean the range is over.
        pastStart =
          page.events.length > 0 &&
          page.events.every((event) => event.getTs() < since);
        for (const event of page.events) {
          if (counted >= limit || slots.length >= EXPORT_MESSAGE_LIMIT) break;
          if (event.getTs() < since) continue;
          const id = event.getId() ?? '';
          const target = editTarget(event);
          if (target) {
            if (event.isDecryptionFailure()) {
              undecryptedEdits.push(event);
              editAwaited.add(target);
            } else {
              keepNewer(edits, event);
            }
            continue;
          }
          const failed = event.isDecryptionFailure() && !event.isRedacted();
          if (failed && isReaction(event)) continue;
          const bundled = event.replacingEvent();
          if (bundled?.isDecryptionFailure()) undecryptedEdits.push(bundled);
          if (failed || bundled?.isDecryptionFailure() || editAwaited.has(id)) {
            slots.push(event);
            counted++;
            continue;
          }
          const message = exportedMessage(room, event, edits.get(id));
          edits.delete(id);
          if (!message) continue;
          slots.push(message);
          if (message.state !== 'deleted-event') counted++;
        }
        token = page.nextToken;
        subscriber.next({ kind: 'progress', messages: slots.length });
      } while (
        token &&
        !pastStart &&
        counted < limit &&
        slots.length < EXPORT_MESSAGE_LIMIT
      );

      const held = slots.filter(
        (slot): slot is MatrixEvent => slot instanceof MatrixEvent,
      );
      await new Promise<void>((resolve) =>
        subscriber.add(
          waitForKeys(
            [...held, ...undecryptedEdits],
            timing.decryptQuietMs,
            (pending) => subscriber.next({ kind: 'decrypting', pending }),
            resolve,
          ),
        ),
      );
      if (cancelled()) return;
      for (const edit of undecryptedEdits) {
        if (!edit.isDecryptionFailure()) keepNewer(edits, edit);
      }
      const messages = slots
        .map((slot) =>
          slot instanceof MatrixEvent
            ? exportedMessage(room, slot, edits.get(slot.getId() ?? ''))
            : slot,
        )
        .filter((message): message is ExportedMessage => message !== null);
      subscriber.next({
        kind: 'done',
        messages: messages.reverse(),
        truncated: range.kind !== 'last' && token !== null && !pastStart,
      });
      subscriber.complete();
    };
    read().catch((error: unknown) => subscriber.error(error));
  });
}

/** Exports a conversation's history for the account that holds it. */
@Injectable({ providedIn: 'root' })
export class ConversationExportService {
  private readonly matrix = inject(MatrixClientService);

  export(key: ConversationKey, range: ExportRange): Observable<ExportStep> {
    return defer(() => {
      const client = this.matrix.clientFor(key.accountId);
      const room = client?.getRoom(key.roomId);
      return client && room
        ? exportHistory(client, room, range)
        : throwError(() => new Error('Conversation is not available.'));
    });
  }
}
