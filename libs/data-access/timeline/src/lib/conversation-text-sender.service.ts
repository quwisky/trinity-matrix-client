import { Injectable, InjectionToken, inject } from '@angular/core';
import {
  Direction,
  EventStatus,
  EventType,
  HTTPError,
  MatrixEvent,
  RelationType,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import {
  type Observable,
  catchError,
  defer,
  finalize,
  from,
  map,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import {
  editMessageContent,
  isRecentSend,
  isWaitingToSend,
  markKeptWaiting,
  renderEdit,
  renderMarkdown,
  whenMarkdownReady,
  replyMessageContent,
  replyTextArt,
  slashCommandContent,
  textMessageContent,
  type Mention,
} from '@trinity/util/matrix';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import {
  DraftStoreService,
  type PendingMessage,
} from '@trinity/platform-native';
import {
  type ConversationTextSendOperation,
  type ConversationTextSendRequest,
  type ConversationTextSender,
} from './conversation-compose';
import { editTarget } from './event-target';
import { editedContent, shownContent } from './shields';
import { conversationDraftKey } from './conversation-draft-key';
import { sendEdit } from './edit-echo';
import { holdUntilSettled } from './waiting-draft';
import { type ConversationKey } from './conversation-messages';

class MissingLocalEchoError extends Error {
  constructor() {
    super('The Matrix SDK accepted a message without exposing its local echo.');
  }
}

@Injectable({ providedIn: 'root' })
class MatrixConversationTextSender implements ConversationTextSender {
  private readonly matrix = inject(MatrixClientService);
  // Its emoticons() map is filled only while the rooms page subscribes run(); else it is empty.
  private readonly packs = inject(ImagePackEditorService);
  private readonly drafts = inject(DraftStoreService);
  /** Txn ids of sends not settled yet, which may have no echo while a reply or edit target loads. */
  private readonly inFlight = new Set<string>();

  send(request: ConversationTextSendRequest): ConversationTextSendOperation {
    const client = this.matrix.clientFor(request.key.accountId);
    const room = client?.getRoom(request.key.roomId) ?? null;
    if (!client || !room || client.getUserId() !== request.key.accountId) {
      return this.settled(of({ kind: 'rejected', retryable: false }));
    }
    const txnId = client.makeTxnId();
    const localEventId = `~${room.roomId}:${txnId}`;
    const draftKey = conversationDraftKey(request.key);
    // A new message is kept by its txn id from the moment it leaves the draft; an edit's text
    // belongs to the message it changes.
    const held = request.intent.kind !== 'edit';
    const kept: PendingMessage = {
      body: request.body,
      sentAt: Date.now(),
      deviceId: client.getDeviceId() ?? undefined,
      after: newestEventId(room),
      mentions: [...request.mentions],
      ...(request.intent.kind === 'reply' && {
        replyTo: request.intent.eventId,
      }),
    };
    if (held) this.drafts.holdWaiting(draftKey, txnId, kept);
    this.inFlight.add(txnId);
    let fetchingTarget = false;
    let loadingMarkdown = false;
    let settled = false;
    const outcome = defer(() => {
      loadingMarkdown = true;
      return whenMarkdownReady();
    }).pipe(
      tap({
        next: () => (loadingMarkdown = false),
        error: () => (loadingMarkdown = false),
      }),
      switchMap(() =>
        this.target(client, room, request, (fetching) => {
          fetchingTarget = fetching;
        }),
      ),
      switchMap((target) => {
        const content = this.content(request, room, target);
        const send = () =>
          client.sendMessage(room.roomId, content as never, txnId);
        if (request.intent.kind === 'edit') {
          return from(
            sendEdit(client, room, request.intent.eventId, txnId, send),
          );
        }
        const sent = send();
        const echo = room.getEventForTxnId(txnId);
        // The markdown engine or the target may have loaded past the account's removal.
        if (echo && this.matrix.keepsDraftsOf(request.key.accountId)) {
          holdUntilSettled(this.drafts, draftKey, echo, {
            ...kept,
            content: content as Record<string, unknown>,
          });
        }
        return from(sent);
      }),
      map(({ event_id }) => {
        if (!event_id || !room.findEventById(event_id)) {
          throw new MissingLocalEchoError();
        }
        return { kind: 'accepted' as const, eventId: event_id };
      }),
      catchError((error: unknown) => {
        if (error instanceof MissingLocalEchoError) {
          return throwError(() => error);
        }
        const echo = room.getEventForTxnId(txnId);
        if (held && echo?.status === EventStatus.NOT_SENT) {
          return of(
            isWaitingToSend(echo)
              ? ({ kind: 'queued' } as const)
              : ({ kind: 'failed' } as const),
          );
        }
        if (held) this.drafts.releaseWaiting(draftKey, txnId);
        return of({ kind: 'rejected', retryable: true } as const);
      }),
      finalize(() => this.inFlight.delete(txnId)),
      tap({
        next: () => (settled = true),
        error: () => (settled = true),
      }),
    );
    return {
      outcome,
      cancel: () => {
        if (settled) return false;
        // Nothing has been sent while the markdown engine or the reply or edit target is loading.
        if (loadingMarkdown || fetchingTarget) {
          settled = true;
          if (held) this.drafts.releaseWaiting(draftKey, txnId);
          return true;
        }
        const localEcho = room.findEventById(localEventId);
        if (!localEcho) return false;
        try {
          client.cancelPendingEvent(localEcho);
          settled = true;
          return true;
        } catch {
          // SENDING means the request may already have crossed the network boundary. Treat
          // that as indeterminate rather than restoring text that could now be a duplicate.
          return false;
        }
      },
    };
  }

  /**
   * A reload drops the SDK's echoes, so each message still held for the conversation becomes a
   * failed echo again, as the SDK restores its own pending events: Retry resends it under its
   * txn id, which the homeserver de-duplicates, and Delete cancels it. One that was on its way or
   * failed only for now waits to go out by itself again. One the timeline already shows as sent is let go.
   */
  restore(key: ConversationKey): void {
    // Rebuilding a held message renders its markdown. A failed load leaves the messages held
    // for the next restore.
    whenMarkdownReady().subscribe({
      next: () => this.restoreHeld(key),
      error: () => undefined,
    });
  }

  private restoreHeld(key: ConversationKey): void {
    const client = this.matrix.clientFor(key.accountId);
    const room = client?.getRoom(key.roomId);
    if (!client || !room || client.getUserId() !== key.accountId) return;
    const draftKey = conversationDraftKey(key);
    const events = room.getLiveTimeline().getEvents();
    const sent = new Set(
      events.map((event) => event.getUnsigned().transaction_id),
    );
    const unmatched = new Set(events);
    for (const [txnId, held] of this.drafts.pendingMessages(draftKey)) {
      if (this.inFlight.has(txnId) || room.getEventForTxnId(txnId)) continue;
      const copy = [...unmatched].find((event) =>
        isSentCopy(event, held, key.accountId),
      );
      // One copy answers for one message: the same text may have been sent twice.
      if (copy) unmatched.delete(copy);
      if (copy || sent.has(txnId)) {
        this.drafts.releaseWaiting(draftKey, txnId);
        continue;
      }
      // Held before it was built: rebuilt as sent, a reply without the quote of its target.
      const content =
        held.content ??
        this.content(
          {
            key,
            body: held.body,
            mentions: held.mentions ?? [],
            intent: held.replyTo
              ? { kind: 'reply', eventId: held.replyTo }
              : { kind: 'message' },
          },
          room,
          undefined,
        );
      const echo = new MatrixEvent({
        type: EventType.RoomMessage,
        content,
        event_id: `~${room.roomId}:${txnId}`,
        sender: key.accountId,
        room_id: room.roomId,
        // Not now: its age limits how long it waits, and a restart must not make its room the
        // most recent one.
        origin_server_ts: held.sentAt ?? Date.now(),
      });
      echo.setTxnId(txnId);
      const after = waitingAfter(held, client.getDeviceId());
      if (after) markKeptWaiting(echo, after);
      echo.setStatus(EventStatus.NOT_SENT);
      room.addPendingEvent(echo, txnId);
      holdUntilSettled(this.drafts, draftKey, echo, held);
    }
  }

  private settled(
    outcome: ConversationTextSendOperation['outcome'],
  ): ConversationTextSendOperation {
    return { outcome, cancel: () => false };
  }

  /**
   * The event a reply quotes or an edit replaces. Either can outlive its target in memory:
   * the compose intent survives the handle, whose retirement trims the room's older history,
   * and a draft survives a restart. Such a target is fetched from the server; when that fails
   * the reply is still sent, keeping its relation but no quote, and the edit is not.
   */
  private target(
    client: MatrixClient,
    room: Room,
    request: ConversationTextSendRequest,
    onFetching: (fetching: boolean) => void,
  ): Observable<MatrixEvent | undefined> {
    return defer(() => {
      if (request.intent.kind === 'message') return of(undefined);
      const { eventId } = request.intent;
      const loaded = room.findEventById(eventId);
      if (loaded) return of(loaded);
      onFetching(true);
      return from(fetchRoomEvent(client, room.roomId, eventId)).pipe(
        finalize(() => onFetching(false)),
      );
    });
  }

  private content(
    request: ConversationTextSendRequest,
    room: Room,
    target: MatrixEvent | undefined,
  ): object {
    const mentions = [...request.mentions];
    const emoticons = this.packs.emoticons();
    switch (request.intent.kind) {
      case 'message':
        return newMessageContent(request.body, mentions, emoticons);
      case 'reply':
        return replyContent(
          room,
          request.intent.eventId,
          request.body,
          mentions,
          emoticons,
          target,
        );
      case 'edit': {
        const original = editedContent(target);
        return editMessageContent(
          request.intent.eventId,
          request.body,
          renderEdit(request.body, original, emoticons, mentions),
          mentions,
          original,
        );
      }
    }
  }
}

/** The newest event of `room` the homeserver has sent. */
function newestEventId(room: Room): string | undefined {
  return room
    .getLiveTimeline()
    .getEvents()
    .filter((event) => event.getId()?.startsWith('$'))
    .at(-1)
    ?.getId();
}

/**
 * The event to look for `held` after, when it may go out by itself: not when it failed for good,
 * is too old, or another device sent it, whose txn id the homeserver does not match with this
 * one's.
 */
function waitingAfter(
  held: PendingMessage,
  deviceId: string | null,
): string | undefined {
  const { waiting, sentAt } = held;
  if (!waiting || sentAt === undefined || !isRecentSend(sentAt))
    return undefined;
  return held.deviceId === deviceId ? held.after : undefined;
}

/**
 * Whether `event` is `held` as the homeserver took it, though it names no transaction: a
 * homeserver tells that only to the device that sent it, which a new sign-in is not.
 */
function isSentCopy(
  event: MatrixEvent,
  held: PendingMessage,
  accountId: string,
): boolean {
  const { content, sentAt, replyTo } = held;
  if (
    !content ||
    sentAt === undefined ||
    event.getSender() !== accountId ||
    event.getUnsigned().transaction_id ||
    event.status !== null ||
    event.getTs() < sentAt
  ) {
    return false;
  }
  const sent = event.getOriginalContent();
  return (
    event.replyEventId === replyTo &&
    ['msgtype', 'body', 'formatted_body'].every(
      (field) => sent[field] === content[field],
    )
  );
}

/** The content of a new message, as the composer sends it: slash commands, then markdown. */
export function newMessageContent(
  body: string,
  mentions: Mention[],
  emoticons: ReadonlyMap<string, string>,
): object {
  const render = (text: string) => renderMarkdown(text, emoticons, mentions);
  return (
    slashCommandContent(body, render, mentions) ??
    textMessageContent(body, render(body), mentions)
  );
}

/**
 * The content of a reply to `eventId`, as the composer sends it: of the slash commands only
 * text art applies. `target` is the message to quote; without one the room's copy is quoted.
 */
export function replyContent(
  room: Room,
  eventId: string,
  body: string,
  mentions: Mention[],
  emoticons: ReadonlyMap<string, string>,
  target?: MatrixEvent,
): object {
  const render = (text: string) => renderMarkdown(text, emoticons, mentions);
  const art = replyTextArt(body, render);
  return replyMessageContent(
    room,
    eventId,
    art?.text ?? body,
    art?.md ?? render(body),
    mentions,
    target,
    shownContent,
  );
}

/** `eventId` from the server, decrypted; undefined when it cannot be had. */
async function fetchRoomEvent(
  client: MatrixClient,
  roomId: string,
  eventId: string,
): Promise<MatrixEvent | undefined> {
  try {
    return await requestRoomEvent(client, roomId, eventId);
  } catch {
    return undefined;
  }
}

/**
 * `eventId` from the server with its latest edit, both decrypted; undefined when the server names another room for it. Rejects when the request fails, so a
 * caller can tell why.
 */
export async function requestRoomEvent(
  client: MatrixClient,
  roomId: string,
  eventId: string,
): Promise<MatrixEvent | undefined> {
  const raw = await client.fetchRoomEvent(roomId, eventId);
  if (raw.room_id && raw.room_id !== roomId) return undefined;
  const event = client.getEventMapper({ decrypt: false })({
    ...raw,
    room_id: roomId,
  });
  if (!event.replacingEvent() && !event.isRedacted()) {
    const edit = await requestLatestEdit(client, roomId, event);
    if (edit) event.makeReplaced(edit);
  }
  const latestEdit = event.replacingEvent();
  for (const encrypted of [event, latestEdit]) {
    if (encrypted?.isEncrypted()) await client.decryptEventIfNeeded(encrypted);
  }
  return event;
}

/**
 * The latest edit of `event` by its sender, not decrypted yet. Not every homeserver sends it
 * along with the message (Tuwunel does not).
 */
async function requestLatestEdit(
  client: MatrixClient,
  roomId: string,
  event: MatrixEvent,
): Promise<MatrixEvent | undefined> {
  const eventId = event.getId() ?? '';
  // shortcut: reads the newest 50, upgrade if others' edits, which do not count, hide the sender's.
  const { chunk } = await client
    .fetchRelations(roomId, eventId, RelationType.Replace, null, {
      dir: Direction.Backward,
      limit: 50,
    })
    .catch((error: unknown) => {
      // The message itself was found, so it is the relations this homeserver does not know.
      if (error instanceof HTTPError && error.httpStatus === 404) {
        return { chunk: [] };
      }
      throw error;
    });
  const mapper = client.getEventMapper({ decrypt: false });
  let latest: MatrixEvent | undefined;
  for (const raw of chunk) {
    const edit = mapper({ ...raw, room_id: roomId });
    if (
      editTarget(edit) === eventId &&
      edit.getSender() === event.getSender() &&
      (!latest || latest.getTs() < edit.getTs())
    ) {
      latest = edit;
    }
  }
  return latest;
}

export const CONVERSATION_TEXT_SENDER =
  new InjectionToken<ConversationTextSender>(
    'conversation-runtime.text-sender',
    {
      providedIn: 'root',
      factory: () => inject(MatrixConversationTextSender),
    },
  );

export type { ConversationTextSender } from './conversation-compose';
