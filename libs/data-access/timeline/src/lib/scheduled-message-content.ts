import {
  EventType,
  MatrixEvent,
  MsgType,
  RelationType,
  THREAD_RELATION_TYPE,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import { type Mention, stripReplyFallbackText } from '@trinity/util/matrix';
import {
  newMessageContent,
  replyContent,
} from './conversation-text-sender.service';
import { showsEdit, shownContent } from './shields';

/** Where a scheduled message goes besides its room: into a thread, as a reply, or both. */
export interface ScheduleContext {
  /** The root of the thread it is sent into. */
  readonly threadId?: string;
  /** The message it replies to. */
  readonly replyTo?: string;
}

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
  /**
   * Whether an edit keeps all of it: a text or emote message that at most replies or is in a
   * thread. An edit or reaction is not.
   */
  readonly editable: boolean;
  /** The root of the thread it is sent into, or null. */
  readonly threadId: string | null;
  /**
   * Set when it replies to a message. `quoted` is null when that message cannot be read any
   * more: deleted, not decryptable or out of reach. Its `snippet` is null for text not to
   * be shown: a spoiler's, or one an edit replaced that cannot be shown yet.
   */
  readonly replyTo: {
    readonly quoted: {
      readonly sender: string;
      readonly snippet: string | null;
    } | null;
  } | null;
  /** Epoch ms. */
  readonly sendAt: number;
  /** Held as plain text although the room is encrypted now: it was scheduled before that. */
  readonly unencrypted: boolean;
}

export type DelayedItem = Record<string, unknown>;
/** The message a reply answers: the room's copy or the server's; undefined when neither has it. */
export type ReplyTargetOf = (
  room: Room,
  eventId: string,
) => Promise<MatrixEvent | undefined>;
/** More of a target's first line than a list row shows is not kept. */
const SNIPPET_LENGTH = 200;
export const RELATION = 'm.relates_to';

/**
 * The text message a delayed event holds, or null for anything else: the account's call
 * memberships are delayed events too. One this device cannot decrypt is left out for the
 * same reason, as nothing says what it is.
 */
export async function scheduledMessage(
  client: MatrixClient,
  item: DelayedItem,
  /** Null when the markdown engine did not load: no message has a source then. */
  emoticons: ReadonlyMap<string, string> | null,
  targetOf: ReplyTargetOf,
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
  // An encrypted event's relation is outside its ciphertext, where the homeserver reads it.
  const relation: unknown = event.getWireContent()[RELATION];
  const content: Record<string, unknown> = {
    ...event.getContent(),
    ...(relation ? { [RELATION]: relation } : {}),
  };
  const body: unknown = content['body'];
  if (
    event.isDecryptionFailure() ||
    event.getType() !== EventType.RoomMessage ||
    typeof body !== 'string'
  ) {
    return null;
  }
  const context = contextOf(relation);
  const room = client.getRoom(event.getRoomId());
  const target =
    context?.replyTo && room
      ? await targetOf(room, context.replyTo)
      : undefined;
  const text =
    content['msgtype'] === MsgType.Text || content['msgtype'] === MsgType.Emote;
  return {
    delayId,
    // A reply's own words: the quote of its target is shown beside them.
    body: context?.replyTo ? stripReplyFallbackText(body) : body,
    source:
      emoticons && context && room && text
        ? sourceOf(content, body, emoticons, room, context.replyTo, target)
        : null,
    content,
    editable: text && context !== null,
    threadId: context?.threadId ?? null,
    replyTo: context?.replyTo
      ? { quoted: target && room ? quotedOf(room, target) : null }
      : null,
    sendAt,
    unencrypted:
      held === EventType.RoomMessage && !!room?.hasEncryptionStateEvent(),
  };
}

/**
 * The reply and thread a held message's relation names; null for a relation that is
 * neither (an edit, a reaction), which no edit here can keep.
 */
export function contextOf(relation: unknown): ScheduleContext | null {
  if (!relation) return {};
  const {
    rel_type: type,
    event_id: related,
    is_falling_back: fallingBack,
    'm.in_reply_to': inReplyTo,
  } = relation as Record<string, unknown>;
  const repliedTo: unknown = (inReplyTo as { event_id?: unknown } | undefined)
    ?.event_id;
  const replyTo = typeof repliedTo === 'string' ? repliedTo : undefined;
  if (type === undefined) return replyTo ? { replyTo } : null;
  if (type !== THREAD_RELATION_TYPE.name || typeof related !== 'string') {
    return null;
  }
  // A thread message that only falls back to a reply quotes nothing.
  return { threadId: related, ...(fallingBack !== true && { replyTo }) };
}

/** Who wrote the message a reply answers and its first line; null when it cannot be read. */
function quotedOf(
  room: Room,
  target: MatrixEvent,
): { sender: string; snippet: string | null } | null {
  const sender = target.getSender();
  const content = shownContent(target);
  const body: unknown = content['body'];
  // A spoiler's plain body holds its text unhidden. A target that is an edit carries the
  // new text a second time.
  const spoiler = [
    content['formatted_body'],
    (content['m.new_content'] as Record<string, unknown> | undefined)?.[
      'formatted_body'
    ],
  ].some((html) => typeof html === 'string' && /data-mx-spoiler/i.test(html));
  // An edit may have hidden or taken back what the message first said. A fetched target's
  // edit is not decrypted, and a room's waits for its own check.
  const staleText =
    !showsEdit(target) &&
    !!(
      target.replacingEvent() ??
      target.getServerAggregatedRelation(RelationType.Replace)
    );
  return sender &&
    typeof body === 'string' &&
    !target.isRedacted() &&
    !target.isDecryptionFailure()
    ? {
        sender: room.getMember(sender)?.name || sender,
        snippet:
          spoiler || staleText
            ? null
            : (stripReplyFallbackText(body).split('\n')[0] ?? '').slice(
                0,
                SNIPPET_LENGTH,
              ),
      }
    : null;
}

/**
 * The content of `body` as the composer sends it now: with `replyTo`, a reply that quotes
 * `target`.
 */
export function builtContent(
  room: Room,
  body: string,
  mentions: Mention[],
  emoticons: ReadonlyMap<string, string>,
  replyTo: string | undefined,
  target: MatrixEvent | undefined,
): object {
  return replyTo
    ? replyContent(room, replyTo, body, mentions, emoticons, target)
    : newMessageContent(body, mentions, emoticons);
}

/**
 * The composer text that builds `content` again, key for key, or null. Tried rather than
 * guessed from the content's shape: a `/spoiler` read as plain text would go out unhidden,
 * a `/plain **x**` would turn bold.
 *
 * The relation is left out of the comparison, since an edit keeps it as it is. A reply is
 * rebuilt around `target` as it reads now: if that was edited or deleted since, its quote no
 * longer matches and there is no source.
 */
export function sourceOf(
  content: Record<string, unknown>,
  body: string,
  emoticons: ReadonlyMap<string, string>,
  room: Room,
  replyTo: string | undefined,
  target: MatrixEvent | undefined,
): string | null {
  const mentions = pillMentions(content);
  const held = canonical(withoutRelation(content));
  const builds = (built: object) => canonical(withoutRelation(built)) === held;
  if (replyTo) {
    const reply = (text: string) =>
      replyContent(room, replyTo, text, mentions, emoticons, target);
    // The quote this reply would open with, found by building one: what follows it in
    // `body` is the text. A reply reads no `/me`, `/plain` or `/spoiler`.
    const quote = (reply('x') as { body: string }).body.slice(0, -1);
    const text = body.startsWith(quote) ? body.slice(quote.length) : null;
    return text !== null && builds(reply(text)) ? text : null;
  }
  return (
    [body, `/me ${body}`, `/plain ${body}`, `/spoiler ${body}`].find((text) =>
      builds(newMessageContent(text, mentions, emoticons)),
    ) ?? null
  );
}

function withoutRelation(content: object): object {
  const { [RELATION]: _relation, ...rest } = content as Record<string, unknown>;
  return rest;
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

/**
 * The mentions of a held message: each pill in its HTML whose user `m.mentions` names. A
 * reply's quote links its target's author, whom the reply builder mentions by itself.
 */
export function pillMentions(content: Record<string, unknown>): Mention[] {
  const html: unknown = content['formatted_body'];
  const notified: unknown = (
    content['m.mentions'] as { user_ids?: unknown } | undefined
  )?.user_ids;
  if (typeof html !== 'string' || !Array.isArray(notified)) return [];
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('mx-reply').forEach((quote) => quote.remove());
  const pills = parsed.querySelectorAll('a[href^="https://matrix.to/#/"]');
  return [...pills]
    .map((pill) => ({
      userId: (pill.getAttribute('href') ?? '').slice(
        'https://matrix.to/#/'.length,
      ),
      display: pill.textContent ?? '',
    }))
    .filter((mention) => mention.display && notified.includes(mention.userId));
}
