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
  from,
  map,
  of,
  switchMap,
} from 'rxjs';
import { type Mention, whenMarkdownReady } from '@trinity/util/matrix';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { conversationDraftKey } from './conversation-draft-key';
import { type ConversationKey } from './conversation-messages';
import { newMessageContent } from './conversation-text-sender.service';

/** A text message the homeserver holds and sends by itself at `sendAt` (MSC4140). */
export interface ScheduledMessage {
  readonly delayId: string;
  readonly body: string;
  /** The composer text that gives this message: an emote carries its `/me`. */
  readonly source: string;
  /** The people it mentions, read back from its pills. */
  readonly mentions: readonly Mention[];
  /** Epoch ms. */
  readonly sendAt: number;
  /** Held as plain text although the room is encrypted now: it was scheduled before that. */
  readonly unencrypted: boolean;
}

export type ScheduleOutcome =
  | { readonly kind: 'scheduled' }
  | {
      readonly kind: 'rejected';
      /** `not-replaced`: the message to replace was sent or cancelled meanwhile. */
      readonly reason: 'too-far' | 'failed' | 'not-replaced';
    };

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
      const read = await Promise.all(
        (await delayedEvents(client))
          .filter(
            (item) => item['room_id'] === key.roomId && !('state_key' in item),
          )
          .map((item) => scheduledMessage(client, item)),
      );
      const messages = read
        .filter((message) => message !== null)
        .sort((a, b) => a.sendAt - b.sendAt);
      this.byRoom.update((rooms) =>
        new Map(rooms).set(conversationDraftKey(key), {
          accountId: key.accountId,
          messages,
        }),
      );
      return true;
    }).pipe(catchError(() => of(false)));
  }

  /**
   * Hand `body` to the homeserver to send at `sendAt` (epoch ms), built as a normal send.
   *
   * `replacing` is the scheduled message this one is an edit of. The homeserver cannot change
   * a held message, so the new one is scheduled first and the old one cancelled after: a
   * failure on the way leaves the old message scheduled and never loses the text.
   */
  schedule(
    key: ConversationKey,
    body: string,
    mentions: readonly Mention[],
    sendAt: number,
    replacing?: string,
  ): Observable<ScheduleOutcome> {
    return whenMarkdownReady().pipe(
      switchMap(async (): Promise<ScheduleOutcome> => {
        const client = this.client(key);
        // The SDK encrypts for a room it knows; for one it does not, it would send plain text.
        if (!client?.getRoom(key.roomId)) {
          return { kind: 'rejected', reason: 'failed' };
        }
        const { delay_id: delayId } = await client._unstable_sendDelayedEvent(
          key.roomId,
          sendAt - Date.now(),
          null,
          EventType.RoomMessage,
          newMessageContent(
            body,
            [...mentions],
            this.packs.emoticons(),
          ) as never,
        );
        if (replacing === undefined) return { kind: 'scheduled' };
        try {
          await client._unstable_cancelScheduledDelayedEvent(replacing);
          return { kind: 'scheduled' };
        } catch {
          // The old message was sent meanwhile or is still held: either way a second copy
          // must not go out. If this fails too, the list shows both.
          await client
            ._unstable_cancelScheduledDelayedEvent(delayId)
            .catch(() => undefined);
          return { kind: 'rejected', reason: 'not-replaced' };
        }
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
        source: content['msgtype'] === MsgType.Emote ? `/me ${body}` : body,
        mentions: pillMentions(content),
        sendAt,
        unencrypted:
          held === EventType.RoomMessage &&
          !!client.getRoom(event.getRoomId())?.hasEncryptionStateEvent(),
      }
    : null;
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
