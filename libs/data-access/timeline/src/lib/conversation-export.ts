import { Injectable, inject } from '@angular/core';
import {
  Direction,
  type MatrixClient,
  type MatrixEvent,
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

export interface ExportedMessage {
  readonly eventId: string;
  readonly sender: string;
  /** The sender's display name in the room now; null when they have none. */
  readonly senderName: string | null;
  readonly ts: number;
  /** The decrypted event type; `m.room.encrypted` when undecryptable. */
  readonly type: string;
  readonly state: 'sent' | 'edited' | 'redacted' | 'undecryptable';
  /** Decrypted, with the newest valid edit applied; null when redacted or undecryptable. */
  readonly content: Readonly<Record<string, unknown>> | null;
}

export type ExportStep =
  | { readonly kind: 'progress'; readonly messages: number }
  | {
      readonly kind: 'done';
      /** Oldest first. */
      readonly messages: readonly ExportedMessage[];
      /** The room holds more messages in the range than {@link EXPORT_MESSAGE_LIMIT}. */
      readonly truncated: boolean;
    };

function exportedMessage(
  room: Room,
  event: MatrixEvent,
  edit: MatrixEvent | undefined,
): ExportedMessage | null {
  const undecryptable = event.isDecryptionFailure() && !event.isRedacted();
  // Nothing says what an undecryptable event is, so only what the wire marks is left out.
  if (undecryptable ? isReaction(event) : !isDisplayableMessage(event)) {
    return null;
  }
  const sender = event.getSender() ?? '';
  const identity = {
    eventId: event.getId() ?? '',
    sender,
    senderName: room.getMember(sender)?.rawDisplayName ?? null,
    ts: event.getTs(),
  };
  if (undecryptable || event.isRedacted()) {
    return {
      ...identity,
      type: event.getWireType(),
      state: undecryptable ? 'undecryptable' : 'redacted',
      content: null,
    };
  }
  const replacement =
    validReplacement(event) ?? (edit && validReplacement(event, edit));
  return {
    ...identity,
    type: event.getType(),
    state: replacement ? 'edited' : 'sent',
    content: replacement
      ? (replacement.getOriginalContent()['m.new_content'] as Record<
          string,
          unknown
        >)
      : event.getOriginalContent(),
  };
}

/**
 * Reads `room`'s messages in `range` from the server, newest page first, without adding
 * anything to the room. Cold: each subscription reads again, and unsubscribing asks for no
 * further page. Reactions and state events are left out; an edit is applied to its message.
 */
export function exportHistory(
  client: MatrixClient,
  room: Room,
  range: ExportRange,
): Observable<ExportStep> {
  return new Observable((subscriber) => {
    const limit =
      range.kind === 'last'
        ? Math.min(range.count, EXPORT_MESSAGE_LIMIT)
        : EXPORT_MESSAGE_LIMIT;
    const since = range.kind === 'since' ? range.ts : -Infinity;
    const read = async (): Promise<void> => {
      const messages: ExportedMessage[] = [];
      /** Edits met before the message they replace, by that message's id. */
      const edits = new Map<string, MatrixEvent>();
      let token: string | null = null;
      let pastStart = false;
      do {
        const page = await fetchHistoryEvents(
          client,
          room.roomId,
          token,
          Direction.Backward,
        );
        await decryptBundledEdits(client, page.events);
        if (subscriber.closed) return;
        for (const event of page.events) {
          if (messages.length >= limit) break;
          if (event.getTs() < since) {
            pastStart = true;
          } else if (!event.isDecryptionFailure() && editTarget(event)) {
            keepNewer(edits, event);
          } else {
            const id = event.getId() ?? '';
            const message = exportedMessage(room, event, edits.get(id));
            edits.delete(id);
            if (message) messages.push(message);
          }
        }
        token = page.nextToken;
        subscriber.next({ kind: 'progress', messages: messages.length });
      } while (token && !pastStart && messages.length < limit);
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
