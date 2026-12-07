import {
  EventType,
  MsgType,
  RelationType,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { renderMarkdown, type RenderedMarkdown } from './markdown-render';
import { escapeHtml } from './message-linkify';
import { stripReplyFallbackText } from './message-view';
import { displayContent } from './replacement';

/**
 * Send-side content builders shared by the main timeline and the in-thread composer, so both
 * render markdown and build edit/reply/reaction payloads identically. No SDK types leak to
 * components; only core services call these.
 *
 * The `m.thread` relation is not built here: the SDK adds it when a `threadId` is passed to
 * the send call.
 */

/** A user mentioned in a composed message (drives `m.mentions` + a matrix.to pill). */
export interface Mention {
  userId: string;
  /** The exact text inserted for the mention (e.g. "@Alice"), matched to place the pill. */
  display: string;
}

/** A mention found in a message's text, at `index`. */
export interface PlacedMention {
  mention: Mention;
  index: number;
}

/**
 * Find each mention's first occurrence in `text` that a longer mention doesn't cover: every
 * occurrence of `@Jo Smith` hides the `@Jo` at its start, so `@Jo` counts only on its own.
 * Mentions not found are left out. A boundary-character rule can't do this: names contain
 * spaces and hyphens, and CJK writers drop the space after a name.
 */
export function placeMentions(
  text: string,
  mentions: readonly Mention[],
): PlacedMention[] {
  const placed: PlacedMention[] = [];
  // One flag per character, so checking an occurrence costs its length, not the claim count.
  const covered = new Uint8Array(text.length);
  const longestFirst = [...mentions].sort(
    (a, b) => b.display.length - a.display.length,
  );
  for (const mention of longestFirst) {
    const { display } = mention;
    const own: number[] = [];
    for (
      let at = text.indexOf(display);
      at !== -1;
      at = text.indexOf(display, at + 1)
    ) {
      if (!covered.subarray(at, at + display.length).includes(1)) {
        own.push(at);
      }
    }
    for (const at of own) {
      covered.fill(1, at, at + display.length);
    }
    if (own.length > 0) {
      placed.push({ mention, index: own[0] });
    }
  }
  return placed;
}

/**
 * `@room` as a word, matching the boundary of the legacy `.m.rule.roomnotif` (`(?<=^|\W)`
 * and `(?=\W|$)`).
 *
 * Sending `m.mentions` suppresses that legacy rule, so a phrasing this misses (`@room,`,
 * `(@room)`, `**@room**`) loses its room ping entirely. A whitespace-only boundary misses them.
 */
const ROOM_MENTION = /(^|\W)@room(\W|$)/;

/**
 * A deliberate `@room` in text the sender wrote, ignoring quoted `>` lines: quoting someone
 * who wrote `@room` must not re-ping the room.
 */
export function mentionsRoom(body: string): boolean {
  return body
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .some((line) => ROOM_MENTION.test(line));
}

/**
 * The `m.mentions` block, always present even when empty.
 *
 * Its presence makes a homeserver skip the legacy body-matching push rules
 * (`.m.rule.contains_display_name`, `.m.rule.roomnotif`), which would fire on words the sender
 * merely quoted. Synapse's rule JSON still lists those rules as enabled; the exclusion lives
 * in its push evaluator. Mentions are therefore deliberate only (MSC3952).
 */
export function mentionsBlock(
  userIds: string[],
  room = false,
): Record<string, unknown> {
  const ids = [...new Set(userIds)].filter(Boolean);
  return {
    'm.mentions': {
      ...(ids.length > 0 ? { user_ids: ids } : {}),
      ...(room ? { room: true } : {}),
    },
  };
}

/**
 * Turn each mention's plain `@display` in the sanitized HTML into a matrix.to pill link, once
 * per mention, where `placeMentions` finds it in the message's text.
 *
 * Works on the parsed DOM, not the serialized string: a string search could match inside an
 * attribute (`@bob` in an autolinked `https://x.test/@bob`) or inside an earlier pill, and
 * splicing an `<a>` there produces malformed markup. Existing links and code are skipped: a
 * pill inside an anchor is invalid nesting, and `"@Bob"` in a code block is a string literal,
 * not a mention.
 */
function applyMentionPills(html: string, mentions: Mention[]): string {
  if (mentions.length === 0) {
    return html;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('a, code, pre')) {
      nodes.push(node as Text);
      starts.push(text.length);
      // `\n` between nodes: a match spanning two nodes can't be wrapped in one pill.
      text += `${node.nodeValue ?? ''}\n`;
    }
  }
  // Last match first: splitting a node then leaves the offsets of earlier matches intact.
  const placed = placeMentions(text, mentions).sort(
    (a, b) => b.index - a.index,
  );
  for (const { mention, index } of placed) {
    let i = starts.length - 1;
    while (starts[i] > index) i--;
    const offset = index - starts[i];
    if (offset + mention.display.length > nodes[i].length) {
      continue;
    }
    const rest = nodes[i].splitText(offset);
    rest.splitText(mention.display.length);
    const pill = doc.createElement('a');
    // No manual escaping: the serializer writes the attribute, so an id carrying `"` or `<`
    // cannot break out.
    pill.setAttribute('href', `https://matrix.to/#/${mention.userId}`);
    pill.textContent = mention.display;
    rest.replaceWith(pill);
  }
  return doc.body.innerHTML;
}

/**
 * Escape text for inline use in `formatted_body`, keeping its line breaks.
 *
 * A raw newline renders as a space under the rendered-HTML container's `white-space: normal`,
 * and replies and `/spoiler` always set `format: org.matrix.custom.html`, so they cannot fall
 * back to the pre-wrap plain-text branch.
 */
export function escapeInlineText(text: string): string {
  return escapeHtml(text).replace(/\r\n?|\n/g, '<br>');
}

/**
 * MSC2530 caption fields for a media message. With a caption, `body` is the caption (rich when
 * markdown formats it) and `filename` keeps the real name; without one, `body` is the name.
 */
export function mediaCaptionFields(
  filename: string,
  caption: string,
): Record<string, unknown> {
  const text = caption.trim();
  if (!text) {
    return { body: filename };
  }
  const md = renderMarkdown(text);
  return {
    body: text,
    filename,
    ...(md.formatted
      ? { format: 'org.matrix.custom.html', formatted_body: md.html }
      : {}),
    // An MSC2530 caption replaces the filename as the body, so a push rule matches on it like
    // on a plain message.
    ...mentionsBlock([], mentionsRoom(text)),
  };
}

/**
 * `m.text` content: rich (HTML) when markdown formatted it or the message mentions someone
 * (the pill needs a `formatted_body`), else plain text. Mentions add `m.mentions` and pills.
 */
export function textMessageContent(
  text: string,
  md: RenderedMarkdown,
  mentions: Mention[] = [],
) {
  // `m.mentions` must not depend on the HTML: it has to survive a message whose markup
  // sanitized away or whose parse threw (`renderMarkdown` returns `html: ''` for both), or the
  // message notifies nobody.
  const notified = mentionsBlock(
    mentions.map((m) => m.userId),
    mentionsRoom(text),
  );
  if (md.html !== '' && (md.formatted || mentions.length > 0)) {
    return {
      msgtype: MsgType.Text,
      body: text,
      format: 'org.matrix.custom.html',
      formatted_body: applyMentionPills(md.html, mentions),
      ...notified,
    };
  }
  return { msgtype: MsgType.Text, body: text, ...notified };
}

/** `m.emote` content (`/me`), rich when the markdown adds formatting. */
export function emoteMessageContent(
  text: string,
  md: RenderedMarkdown,
  mentions: Mention[] = [],
) {
  // As in `textMessageContent`: the notification outlives the markup.
  const notified = mentionsBlock(
    mentions.map((m) => m.userId),
    mentionsRoom(text),
  );
  if (md.html !== '' && (md.formatted || mentions.length > 0)) {
    return {
      msgtype: MsgType.Emote,
      body: text,
      format: 'org.matrix.custom.html',
      formatted_body: applyMentionPills(md.html, mentions),
      ...notified,
    };
  }
  return { msgtype: MsgType.Emote, body: text, ...notified };
}

/** `m.location` content for a shared point, with the `geo:` URI + MSC3488 fields. */
export function locationMessageContent(
  lat: number,
  lng: number,
  label = 'Shared location',
) {
  const geoUri = `geo:${lat},${lng}`;
  return {
    msgtype: MsgType.Location,
    body: label,
    geo_uri: geoUri,
    'org.matrix.msc3488.location': { uri: geoUri, description: label },
    'org.matrix.msc3488.asset': { type: 'm.self' },
    'org.matrix.msc1767.text': label,
  };
}

/**
 * `m.replace` edit content targeting `messageId`, with the leading `* ` fallback.
 *
 * `m.mentions` appears both at the top level and in `m.new_content`: the nested copy is
 * effective, the top-level one stops legacy body rules firing on the `* …` fallback.
 *
 * `original` is the msgtype of the message being edited: an emote or a notice stays one.
 */
export function editMessageContent(
  messageId: string,
  text: string,
  md: RenderedMarkdown,
  mentions: Mention[] = [],
  original?: unknown,
) {
  const rich = md.html !== '' && (md.formatted || mentions.length > 0);
  const msgtype =
    original === MsgType.Emote || original === MsgType.Notice
      ? original
      : MsgType.Text;
  return {
    msgtype,
    body: `* ${text}`,
    // The top-level body is `* <the whole new text>`, and legacy body-matching rules evaluate
    // it before `.m.rule.suppress_edits`. Without this block, fixing a typo in a quote
    // re-notifies everyone the quote names.
    ...mentionsBlock(
      mentions.map((m) => m.userId),
      mentionsRoom(text),
    ),
    ...(rich
      ? {
          format: 'org.matrix.custom.html',
          formatted_body: `* ${applyMentionPills(md.html, mentions)}`,
        }
      : {}),
    'm.new_content': { ...textMessageContent(text, md, mentions), msgtype },
    'm.relates_to': {
      rel_type: RelationType.Replace,
      event_id: messageId,
    },
  };
}

/**
 * Rich-reply content (`m.in_reply_to`): a plain `> …` quote in `body` and an `<mx-reply>`
 * block in `formatted_body`. With a `threadId` the SDK layers the `m.thread` relation on top
 * with `is_falling_back: false`.
 *
 * `target` defaults to the room's copy of `messageId`; pass one fetched from the server when
 * the room no longer holds it. With no target the reply keeps its relation but carries no
 * quote: the fallback is optional, and an empty `> <>` one is worse. `contentOf` picks what
 * of the target to quote; a timeline passes what the target's own row shows.
 */
export function replyMessageContent(
  room: Room,
  messageId: string,
  text: string,
  md: RenderedMarkdown,
  mentions: Mention[] = [],
  target: MatrixEvent | undefined = room.findEventById(messageId),
  contentOf: (event: MatrixEvent) => Record<string, unknown> = displayContent,
) {
  const replyHtml = applyMentionPills(
    md.formatted ? md.html : escapeInlineText(text),
    mentions,
  );
  const sender = target?.getSender() ?? '';
  // A target that failed to decrypt still names its author, who is pinged, but its body is
  // the SDK's "Unable to decrypt" placeholder, which is not worth quoting.
  const quote =
    target && sender && !target.isDecryptionFailure()
      ? replyFallback(room, messageId, sender, target, contentOf)
      : null;
  return {
    msgtype: MsgType.Text,
    body: quote ? `${quote.body}${text}` : text,
    format: 'org.matrix.custom.html',
    formatted_body: `${quote?.html ?? ''}${replyHtml}`,
    'm.relates_to': { 'm.in_reply_to': { event_id: messageId } },
    // A reply pings the author plus anyone @-mentioned in the reply. `text` is the reply's own
    // words, not `body`, whose quoted fallback would re-ping the quoted message's @room.
    ...mentionsBlock(
      [sender, ...mentions.map((m) => m.userId)],
      mentionsRoom(text),
    ),
  };
}

/** The `> <sender> …` body quote and `<mx-reply>` block a reply carries for `target`. */
function replyFallback(
  room: Room,
  messageId: string,
  sender: string,
  target: MatrixEvent,
  contentOf: (event: MatrixEvent) => Record<string, unknown>,
): { body: string; html: string } {
  const origBody = stripReplyFallbackText(contentOf(target)['body']);
  const firstLine = origBody.split('\n')[0] ?? '';
  // Escape the ids interpolated into href attributes: a hostile sender/room id must not break
  // out of the attribute and inject markup.
  const roomLink = `https://matrix.to/#/${escapeHtml(room.roomId)}/${escapeHtml(messageId)}`;
  const userLink = `https://matrix.to/#/${escapeHtml(sender)}`;
  return {
    body: `> <${sender}> ${firstLine}\n\n`,
    html:
      `<mx-reply><blockquote>` +
      `<a href="${roomLink}">In reply to</a> ` +
      `<a href="${userLink}">${escapeHtml(sender)}</a><br>` +
      `${escapeHtml(firstLine)}</blockquote></mx-reply>`,
  };
}

/** `m.annotation` reaction content for `messageId`/`key`. */
export function annotationContent(messageId: string, key: string) {
  return {
    'm.relates_to': {
      rel_type: RelationType.Annotation,
      event_id: messageId,
      key,
    },
  };
}

/**
 * The ids of the current user's own live reaction events for a key on a message. Usually one,
 * but two devices can each send one, and un-reacting must remove them all.
 */
export function myReactionIds(
  client: MatrixClient,
  room: Room,
  messageId: string,
  key: string,
): string[] {
  const annotations = room.relations
    .getChildEventsForEvent(
      messageId,
      RelationType.Annotation,
      EventType.Reaction,
    )
    ?.getSortedAnnotationsByKey();
  const match = annotations?.find(([k]) => k === key);
  if (!match) {
    return [];
  }
  const myId = client.getUserId();
  return [...match[1]].flatMap((e) => {
    const id = e.getId();
    return id && !e.isRedacted() && e.getSender() === myId ? [id] : [];
  });
}

/**
 * Short, single-line preview of a message event's text, for the thread indicator and the room
 * list's muted last-message line. Handles undecryptable and redacted events, strips any
 * reply-fallback quote, and returns '…' when nothing renders. `content` is what to preview,
 * by default the message's checked current content. Text that arrived unencrypted is shown as
 * is; callers mark it themselves.
 */
export function messagePreview(
  event: MatrixEvent,
  content: Record<string, unknown> = displayContent(event),
): string {
  if (event.isDecryptionFailure()) {
    return '⚠️ Unable to decrypt';
  }
  if (event.isRedacted()) {
    return '(message deleted)';
  }
  const body = stripReplyFallbackText(content['body']);
  return body.replace(/\s+/g, ' ').trim() || '…';
}
