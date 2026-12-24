import { Injectable, effect, inject, signal } from '@angular/core';
import {
  EventType,
  MatrixError,
  MsgType,
  MatrixEvent,
  UNSTABLE_MSC4140_DELAYED_EVENTS,
  type MatrixClient,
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
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { conversationDraftKey } from './conversation-draft-key';
import { type ConversationKey } from './conversation-messages';
import { newMessageContent } from './conversation-text-sender.service';

/** A text message the homeserver holds and sends by itself at `sendAt` (MSC4140). */
export interface ScheduledMessage {
  readonly delayId: string;
  readonly body: string;
  /**
   * The composer text that builds exactly this message, or null when none does (text art, a
   * mention with no pill, another client's formatting): then only its time can be changed.
   */
  readonly source: string | null;
  /** What the homeserver holds, decrypted: an edit of the time alone sends it again as it is. */
  readonly content: Readonly<Record<string, unknown>>;
  /** Whether an edit keeps all of it: a text or emote message that relates to no other. */
  readonly editable: boolean;
  /** Epoch ms. */
  readonly sendAt: number;
  /** Held as plain text although the room is encrypted now: it was scheduled before that. */
  readonly unencrypted: boolean;
}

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
  private readonly byRoom = signal<
    ReadonlyMap<
      string,
      { accountId: string; messages: readonly ScheduledMessage[] }
    >
  >(new Map());
  /** Reads in the order they started, and the latest one each room's list came from. */
  private reads = 0;
  private readonly shownRead = new Map<string, number>();

  constructor() {
    // An account that signed out leaves no list behind for whoever signs in next.
    effect(() => {
      const signedIn = this.matrix.accountIds();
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
        held.map((item) => scheduledMessage(client, item, emoticons)),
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

  /** Hand `body` to the homeserver to send at `sendAt` (epoch ms), built as a normal send. */
  schedule(
    key: ConversationKey,
    body: string,
    mentions: readonly Mention[],
    sendAt: number,
  ): Observable<ScheduleOutcome> {
    return this.attempt(key, async (client) => {
      await hold(
        client,
        key.roomId,
        newMessageContent(body, [...mentions], this.packs.emoticons()),
        sendAt,
      );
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
   * Text left as `old.source` is not rebuilt: what is held is sent again unchanged.
   */
  replace(
    key: ConversationKey,
    old: ScheduledMessage,
    text: string,
    sendAt: number,
  ): Observable<ScheduleOutcome> {
    return this.attempt(key, async (client) => {
      if (!old.editable) return { kind: 'rejected', reason: 'failed' };
      if (old.sendAt - Date.now() < DUE_SOON_MS) {
        return { kind: 'rejected', reason: 'due' };
      }
      const rewritten =
        old.source !== null && text.trim() !== old.source.trim();
      await hold(
        client,
        key.roomId,
        rewritten
          ? newMessageContent(
              text,
              // Longest match first, as the composer has it: `@Jo` is not in `@Jo Smith`.
              placeMentions(text, pillMentions(old.content)).map(
                (placed) => placed.mention,
              ),
              this.packs.emoticons(),
            )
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

  /** Run a scheduling step for a room the SDK knows, then read the room's list again. */
  private attempt(
    key: ConversationKey,
    step: (client: MatrixClient) => Promise<ScheduleOutcome>,
  ): Observable<ScheduleOutcome> {
    return whenMarkdownReady().pipe(
      switchMap(async (): Promise<ScheduleOutcome> => {
        const client = this.client(key);
        // The SDK encrypts for a room it knows; for one it does not, it would send plain text.
        return client?.getRoom(key.roomId)
          ? step(client)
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

type DelayedItem = Record<string, unknown>;

async function hold(
  client: MatrixClient,
  roomId: string,
  content: object,
  sendAt: number,
): Promise<void> {
  await client._unstable_sendDelayedEvent(
    roomId,
    sendAt - Date.now(),
    null,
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

/**
 * The text message a delayed event holds, or null for anything else: the account's call
 * memberships are delayed events too. One this device cannot decrypt is left out for the
 * same reason, as nothing says what it is.
 */
async function scheduledMessage(
  client: MatrixClient,
  item: DelayedItem,
  /** Null when the markdown engine did not load: no message has a source then. */
  emoticons: ReadonlyMap<string, string> | null,
): Promise<ScheduledMessage | null> {
  const delayId = item['delay_id'];
  const sendAt = Number(item['running_since']) + Number(item['delay']);
  if (typeof delayId !== 'string' || !Number.isFinite(sendAt)) return null;
  const held = item['type'];
  const event = new MatrixEvent({
    type: String(held),
    content: (item['content'] ?? {}) as Record<string, unknown>,
    room_id: String(item['room_id']),
    sender: client.getSafeUserId(),
    event_id: `$scheduled-${delayId}`,
    origin_server_ts: Number(item['running_since']),
  });
  if (event.isEncrypted()) await client.decryptEventIfNeeded(event);
  const content = event.getContent();
  const body: unknown = content['body'];
  return !event.isDecryptionFailure() &&
    event.getType() === EventType.RoomMessage &&
    typeof body === 'string'
    ? {
        delayId,
        body,
        source: emoticons && sourceOf(content, body, emoticons),
        content,
        editable:
          (content['msgtype'] === MsgType.Text ||
            content['msgtype'] === MsgType.Emote) &&
          !('m.relates_to' in content),
        sendAt,
        unencrypted:
          held === EventType.RoomMessage &&
          !!client.getRoom(event.getRoomId())?.hasEncryptionStateEvent(),
      }
    : null;
}

/**
 * The composer text that builds `content` again, key for key, or null. Tried rather than
 * guessed from the content's shape: a `/spoiler` read as plain text would go out unhidden,
 * a `/plain **x**` would turn bold.
 */
function sourceOf(
  content: Record<string, unknown>,
  body: string,
  emoticons: ReadonlyMap<string, string>,
): string | null {
  const mentions = pillMentions(content);
  const held = canonical(content);
  return (
    [body, `/me ${body}`, `/plain ${body}`, `/spoiler ${body}`].find(
      (text) =>
        canonical(newMessageContent(text, mentions, emoticons)) === held,
    ) ?? null
  );
}

/** `value` as JSON with sorted keys: the homeserver returns content in another key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    nested && typeof nested === 'object' && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : nested,
  );
}

/** The mentions of a held message: each pill in its HTML whose user `m.mentions` names. */
function pillMentions(content: Record<string, unknown>): Mention[] {
  const html: unknown = content['formatted_body'];
  const notified: unknown = (
    content['m.mentions'] as { user_ids?: unknown } | undefined
  )?.user_ids;
  if (typeof html !== 'string' || !Array.isArray(notified)) return [];
  const pills = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelectorAll('a[href^="https://matrix.to/#/"]');
  return [...pills]
    .map((pill) => ({
      userId: (pill.getAttribute('href') ?? '').slice(
        'https://matrix.to/#/'.length,
      ),
      display: pill.textContent ?? '',
    }))
    .filter((mention) => mention.display && notified.includes(mention.userId));
}
