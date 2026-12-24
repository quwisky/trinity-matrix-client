import { Injectable, effect, inject, signal } from '@angular/core';
import {
  EventType,
  MatrixError,
  THREAD_RELATION_TYPE,
  type MatrixEvent,
  UNSTABLE_MSC4140_DELAYED_EVENTS,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import {
  type Observable,
  catchError,
  defer,
  firstValueFrom,
  from,
  map,
  of,
  switchMap,
} from 'rxjs';
import {
  type Mention,
  placeMentions,
  whenMarkdownReady,
} from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { conversationDraftKey } from './conversation-draft-key';
import { requestRoomEvent } from './conversation-text-sender.service';
import { type ConversationKey } from './conversation-messages';
import {
  RELATION,
  builtContent,
  contextOf,
  pillMentions,
  scheduledMessage,
  sourceOf,
  type DelayedItem,
  type ScheduleContext,
  type ScheduledMessage,
} from './scheduled-message-content';

export type {
  ScheduleContext,
  ScheduledMessage,
} from './scheduled-message-content';

export type ScheduleOutcome =
  | {
      readonly kind: 'scheduled';
      /**
       * Set when an edit could not cancel the message it replaces: `gone` when the
       * homeserver no longer holds it (sent or cancelled meanwhile), `kept` when it may
       * still, so both are scheduled.
       */
      readonly old?: 'gone' | 'kept';
    }
  | {
      readonly kind: 'rejected';
      /** `due`: the message to replace is sent within moments, too late to change. */
      readonly reason: 'too-far' | 'failed' | 'due';
    };

/** An edit this close to the old message's time could see both it and its replacement sent. */
const DUE_SOON_MS = 10_000;
/** What Synapse answers when the delay is longer than it allows. */
const DELAY_TOO_LARGE = 'ORG.MATRIX.MSC4140_DELAY_TOO_LARGE';
const NONE: readonly ScheduledMessage[] = Object.freeze([]);

/**
 * Messages sent later. The homeserver holds each one and sends it at its time, so nothing
 * depends on Trinity running; this service only schedules, lists and manages them.
 *
 * In an encrypted room the SDK encrypts the message when it is scheduled, with the keys the
 * room has then: a member or device that appears before it is sent cannot read it.
 */
@Injectable({ providedIn: 'root' })
export class ScheduledMessages {
  private readonly matrix = inject(MatrixClientService);
  private readonly packs = inject(ImagePackEditorService);
  private readonly spoiler = inject(SPOILER_LABEL);
  private readonly byRoom = signal<
    ReadonlyMap<
      string,
      { accountId: string; messages: readonly ScheduledMessage[] }
    >
  >(new Map());
  /** Reads in the order they started, and the latest one each room's list came from. */
  private reads = 0;
  private readonly shownRead = new Map<string, number>();
  /**
   * The reply targets fetched for the room last read, so that its lists and every later read
   * ask the homeserver once for each.
   */
  private targets: {
    readonly room: string;
    readonly fetched: Map<string, Promise<MatrixEvent | undefined>>;
  } | null = null;

  constructor() {
    // An account that signed out leaves no list behind for whoever signs in next.
    effect(() => {
      const signedIn = this.matrix.accountIds();
      this.targets = null;
      this.byRoom.update(
        (rooms) =>
          new Map(
            [...rooms].filter(([, room]) => signedIn.includes(room.accountId)),
          ),
      );
    });
  }

  /** The room's scheduled messages as {@link refresh} last read them, soonest first. */
  scheduledIn(key: ConversationKey): readonly ScheduledMessage[] {
    return this.byRoom().get(conversationDraftKey(key))?.messages ?? NONE;
  }

  /** Whether a message scheduled in the room is encrypted when it is scheduled. */
  isEncrypted(key: ConversationKey): boolean {
    return (
      this.matrix
        .clientFor(key.accountId)
        ?.getRoom(key.roomId)
        ?.hasEncryptionStateEvent() ?? false
    );
  }

  /**
   * The longest the account's homeserver holds a message, in ms: 0 when it holds none,
   * Infinity when it does not say.
   */
  maxDelayMs(accountId: string): Observable<number> {
    return defer(async () => {
      const client = this.matrix.clientFor(accountId);
      if (
        !(await client?.doesServerSupportUnstableFeature(
          UNSTABLE_MSC4140_DELAYED_EVENTS,
        ))
      ) {
        return 0;
      }
      const capabilities = await client?.getCapabilities();
      const limits =
        capabilities?.['m.delayed_events'] ??
        capabilities?.['org.matrix.msc4140.delayed_events'];
      return limits?.max_delay_ms ?? Number.POSITIVE_INFINITY;
    }).pipe(catchError(() => of(0)));
  }

  /**
   * Read the room's scheduled messages again. Emits whether they were read: a failed read
   * keeps the last list.
   */
  refresh(key: ConversationKey): Observable<boolean> {
    return defer(async () => {
      const client = this.client(key);
      if (!client) return false;
      const room = conversationDraftKey(key);
      const thisRead = ++this.reads;
      const held = (await delayedEvents(client)).filter(
        (item) => item['room_id'] === key.roomId && !('state_key' in item),
      );
      // `source` is found by building content, which needs the markdown engine. Without
      // it the list is still read, so that a message can be cancelled.
      const emoticons = !held.length
        ? null
        : await firstValueFrom(whenMarkdownReady()).then(
            () => this.packs.emoticons(),
            () => null,
          );
      const read = await Promise.all(
        held.map((item) =>
          scheduledMessage(
            client,
            item,
            emoticons,
            (target, eventId) => this.replyTarget(client, target, key, eventId),
            this.spoiler,
          ),
        ),
      );
      // An older read that finishes after a newer one changes nothing.
      if ((this.shownRead.get(room) ?? 0) > thisRead) return true;
      this.shownRead.set(room, thisRead);
      const messages = read
        .filter((message) => message !== null)
        .sort((a, b) => a.sendAt - b.sendAt);
      this.byRoom.update((rooms) =>
        new Map(rooms).set(room, {
          accountId: key.accountId,
          messages,
        }),
      );
      return true;
    }).pipe(catchError(() => of(false)));
  }

  /**
   * Hand `body` to the homeserver to send at `sendAt` (epoch ms), built as a normal send
   * into `context`. The SDK adds a thread's relation, as it does for a message sent now.
   */
  schedule(
    key: ConversationKey,
    body: string,
    mentions: readonly Mention[],
    sendAt: number,
    context: ScheduleContext = {},
  ): Observable<ScheduleOutcome> {
    return this.attempt(key, async (client, room) => {
      const { threadId, replyTo } = context;
      const content = builtContent(
        room,
        body,
        [...mentions],
        this.packs.emoticons(),
        replyTo,
        replyTo
          ? await this.replyTarget(client, room, key, replyTo)
          : undefined,
      );
      // The SDK leaves the fallback reply out of a thread it has no `Thread` for, which is
      // one nobody answered yet. A message sent now has that created first and so falls
      // back to its root; creating it here would leave an empty thread after a cancel.
      if (threadId && !replyTo && !room.getThread(threadId)) {
        Object.assign(content, {
          [RELATION]: {
            rel_type: THREAD_RELATION_TYPE.name,
            event_id: threadId,
            is_falling_back: true,
            'm.in_reply_to': { event_id: threadId },
          },
        });
      }
      await hold(client, key.roomId, content, sendAt, threadId);
      return { kind: 'scheduled' };
    });
  }

  /**
   * Change the text or time of `old`. The homeserver cannot change a held message, so the
   * new one is scheduled first and the old one cancelled after; nothing is ever taken back,
   * so at every point the homeserver holds at least one of them:
   *
   * - the new one is refused: rejected, `old` stays scheduled and Save can be tried again;
   * - the old one is cancelled: scheduled, the new one alone is held;
   * - the old one is not found (404: sent or cancelled meanwhile, the homeserver does not
   *   say which): scheduled with `old: 'gone'`, the new one alone is held;
   * - cancelling fails any other way: scheduled with `old: 'kept'`, both may be held and
   *   the list, read again, shows what is.
   *
   * Text left as `old.source` is not rebuilt: what is held is sent again unchanged. Rebuilt
   * text keeps the relation of `old`, so it stays the same reply in the same thread.
   */
  replace(
    key: ConversationKey,
    old: ScheduledMessage,
    text: string,
    sendAt: number,
  ): Observable<ScheduleOutcome> {
    return this.attempt(key, async (client, room) => {
      if (!old.editable) return { kind: 'rejected', reason: 'failed' };
      if (old.sendAt - Date.now() < DUE_SOON_MS) {
        return { kind: 'rejected', reason: 'due' };
      }
      const rewritten =
        old.source !== null && text.trim() !== old.source.trim();
      const emoticons = this.packs.emoticons();
      const replyTo = contextOf(old.content[RELATION])?.replyTo;
      const target =
        rewritten && replyTo
          ? await this.replyTarget(client, room, key, replyTo)
          : undefined;
      // Its target may be out of reach now, or read differently than when the list was
      // read: the rebuilt reply would lose its quote and the mention of whom it answers.
      if (
        rewritten &&
        replyTo &&
        sourceOf(
          old.content,
          String(old.content['body']),
          emoticons,
          room,
          replyTo,
          target,
        ) !== old.source
      ) {
        return { kind: 'rejected', reason: 'failed' };
      }
      await hold(
        client,
        key.roomId,
        rewritten
          ? {
              ...builtContent(
                room,
                text,
                // Longest match first, as the composer has it: `@Jo` is not in `@Jo Smith`.
                placeMentions(text, pillMentions(old.content)).map(
                  (placed) => placed.mention,
                ),
                emoticons,
                replyTo,
                target,
              ),
              ...(RELATION in old.content && {
                [RELATION]: old.content[RELATION],
              }),
            }
          : old.content,
        sendAt,
      );
      try {
        await client._unstable_cancelScheduledDelayedEvent(old.delayId);
        return { kind: 'scheduled' };
      } catch (error) {
        return {
          kind: 'scheduled',
          old:
            // Not any 404: a homeserver without the endpoint answers M_UNRECOGNIZED.
            error instanceof MatrixError &&
            error.httpStatus === 404 &&
            error.errcode === 'M_NOT_FOUND'
              ? 'gone'
              : 'kept',
        };
      }
    });
  }

  /**
   * The message a reply answers: the room's copy, or the homeserver's, asked for once. A
   * request that failed is made again next time, unless the homeserver said the message is
   * not there or not for this account.
   */
  private replyTarget(
    client: MatrixClient,
    room: Room,
    key: ConversationKey,
    eventId: string,
  ): Promise<MatrixEvent | undefined> {
    const loaded = room.findEventById(eventId);
    if (loaded) return Promise.resolve(loaded);
    const roomKey = conversationDraftKey(key);
    if (this.targets?.room !== roomKey) {
      this.targets = { room: roomKey, fetched: new Map() };
    }
    const { fetched } = this.targets;
    let target = fetched.get(eventId);
    if (!target) {
      target = requestRoomEvent(client, room.roomId, eventId).catch(
        (error: unknown) => {
          const final =
            error instanceof MatrixError &&
            (error.httpStatus === 404 || error.httpStatus === 403);
          if (!final) fetched.delete(eventId);
          return undefined;
        },
      );
      fetched.set(eventId, target);
    }
    return target;
  }

  /** Run a scheduling step for a room the SDK knows, then read the room's list again. */
  private attempt(
    key: ConversationKey,
    step: (client: MatrixClient, room: Room) => Promise<ScheduleOutcome>,
  ): Observable<ScheduleOutcome> {
    return whenMarkdownReady().pipe(
      switchMap(async (): Promise<ScheduleOutcome> => {
        const client = this.client(key);
        const room = client?.getRoom(key.roomId);
        // The SDK encrypts for a room it knows; for one it does not, it would send plain text.
        return client && room
          ? step(client, room)
          : { kind: 'rejected', reason: 'failed' };
      }),
      catchError((error: unknown) =>
        of<ScheduleOutcome>({
          kind: 'rejected',
          reason:
            error instanceof MatrixError && error.errcode === DELAY_TOO_LARGE
              ? 'too-far'
              : 'failed',
        }),
      ),
      switchMap((outcome) => this.refresh(key).pipe(map(() => outcome))),
    );
  }

  /** Send a scheduled message now. Emits whether the homeserver did. */
  sendNow(key: ConversationKey, delayId: string): Observable<boolean> {
    return this.manage(key, (client) =>
      client._unstable_sendScheduledDelayedEvent(delayId),
    );
  }

  /** Cancel a scheduled message. Emits whether the homeserver did. */
  cancel(key: ConversationKey, delayId: string): Observable<boolean> {
    return this.manage(key, (client) =>
      client._unstable_cancelScheduledDelayedEvent(delayId),
    );
  }

  /** The account's client, or null when it is not that account's any more. */
  private client(key: ConversationKey): MatrixClient | null {
    const client = this.matrix.clientFor(key.accountId);
    return client?.getUserId() === key.accountId ? client : null;
  }

  private manage(
    key: ConversationKey,
    action: (client: MatrixClient) => Promise<unknown>,
  ): Observable<boolean> {
    return defer(() => {
      const client = this.client(key);
      return client ? from(action(client)).pipe(map(() => true)) : of(false);
    }).pipe(
      catchError(() => of(false)),
      // Also after a failure: the message may have been sent or cancelled elsewhere meanwhile.
      switchMap((done) => this.refresh(key).pipe(map(() => done))),
    );
  }
}

/**
 * With a `threadId` the SDK adds the thread relation to `content`, by the code that adds it
 * to a message sent now. In an encrypted room it also leaves any relation readable by the
 * homeserver, as it does then.
 */
async function hold(
  client: MatrixClient,
  roomId: string,
  content: object,
  sendAt: number,
  threadId: string | null = null,
): Promise<void> {
  await client._unstable_sendDelayedEvent(
    roomId,
    sendAt - Date.now(),
    threadId,
    EventType.RoomMessage,
    content as never,
  );
}

/** Every delayed event the account has waiting, in all rooms. */
async function delayedEvents(client: MatrixClient): Promise<DelayedItem[]> {
  const items: DelayedItem[] = [];
  let from: string | undefined;
  do {
    // Synapse 1.164 answers with `delayed_events`, an earlier revision of MSC4140 than the
    // `scheduled` the SDK declares.
    const page: {
      scheduled?: unknown;
      delayed_events?: unknown;
      next_batch?: string;
    } = await client._unstable_getDelayedEvents('scheduled', undefined, from);
    const listed = page.scheduled ?? page.delayed_events;
    if (Array.isArray(listed)) items.push(...(listed as DelayedItem[]));
    from = page.next_batch;
  } while (from);
  return items;
}
