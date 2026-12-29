import { escapeHtml, escapeInlineText } from './message-linkify';
import { stripReplyFallbackText } from './reply-fallback';

/** Words a hidden spoiler where its text would stand: "Spoiler", or that with its reason. */
export type SpoilerLabel = (reason: string | null) => string;

/**
 * The label a reply's fallback quote carries, which other clients show as it is, and the one
 * a preview falls back to when its caller has no translator.
 */
export const ENGLISH_SPOILER_LABEL: SpoilerLabel = (reason) =>
  reason ? `Spoiler: ${reason}` : 'Spoiler';

/** A {@link SpoilerLabel} in the user's language, from the `common` translations. */
export function spoilerLabelOf(
  translate: (key: string, params?: Record<string, unknown>) => string,
): SpoilerLabel {
  return (reason) =>
    reason
      ? translate('spoiler.labelReason', { reason })
      : translate('spoiler.label');
}

/** Attribute names are not case-sensitive in HTML. */
const SPOILER_ATTRIBUTE = /data-mx-spoiler/i;

/** Elements that stand on lines of their own in plain text. */
const BLOCKS =
  'p, div, li, blockquote, pre, tr, details, h1, h2, h3, h4, h5, h6';

/** Whether `html` names the attribute anywhere. A cheap test: it never parses. */
function namesSpoiler(html: unknown): html is string {
  return typeof html === 'string' && SPOILER_ATTRIBUTE.test(html);
}

/**
 * The `m.new_content` of an edit event, which carries the new text a second time. Content
 * that names no relation counts as an edit too: decrypted content may come without the
 * `m.relates_to` the spec keeps outside the encryption.
 */
function editedContentOf(
  content: Readonly<Record<string, unknown>>,
): Record<string, unknown> | undefined {
  const relation = content['m.relates_to'] as
    { rel_type?: unknown } | null | undefined;
  const edited: unknown = content['m.new_content'];
  return (relation == null || relation.rel_type === 'm.replace') &&
    typeof edited === 'object' &&
    edited !== null &&
    !Array.isArray(edited)
    ? (edited as Record<string, unknown>)
    : undefined;
}

/**
 * The HTML of a message a part of which is a spoiler, or null. An edit event is judged by
 * its `m.new_content` alone: its own text is what older clients show instead, and opens
 * with `* `.
 */
export function spoilerHtmlOf(
  content: Readonly<Record<string, unknown>>,
): string | null {
  const html = (editedContentOf(content) ?? content)['formatted_body'];
  return namesSpoiler(html) ? html : null;
}

/**
 * Whether a part of the message is a spoiler. For an edit event, also when only the text
 * it carries for older clients marks one.
 */
export function hasSpoiler(
  content: Readonly<Record<string, unknown>>,
): boolean {
  return (
    spoilerHtmlOf(content) !== null || namesSpoiler(content['formatted_body'])
  );
}

/** `text` as one spoiler, as `/spoiler` sends it: as typed, never read as markdown. */
export function spoilerHtml(text: string, reason = ''): string {
  const attribute = reason
    ? `data-mx-spoiler="${escapeHtml(reason)}"`
    : 'data-mx-spoiler';
  return `<span ${attribute}>${escapeInlineText(text)}</span>`;
}

/**
 * The reason of a message that is one spoiler and nothing else, as `/spoiler` sends it: `''`
 * when it gives none. Null for any other message, one only partly hidden included.
 *
 * Other clients send the same message in other shapes, which read the same: in a paragraph,
 * with a line break after it, or after the quote of a reply.
 */
export function wholeSpoilerReason(
  content: Readonly<Record<string, unknown>>,
): string | null {
  const html = spoilerHtmlOf(content);
  if (html === null) return null;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  body.querySelectorAll('mx-reply').forEach((quote) => quote.remove());
  const inBody = onlyShownChild(body);
  const only = inBody?.matches('p') ? onlyShownChild(inBody) : inBody;
  return only?.matches('span[data-mx-spoiler]')
    ? only.getAttribute('data-mx-spoiler')
    : null;
}

/** The one child of `parent` that shows anything, blank text and line breaks aside. */
function onlyShownChild(parent: Element): Element | null {
  const shown = [...parent.childNodes].filter(
    (node) => node.nodeName !== 'BR' && node.textContent?.trim(),
  );
  return shown.length === 1 && shown[0] instanceof Element ? shown[0] : null;
}

/**
 * A message's plain text for a place that shows it unasked (a preview, a quote, a
 * notification), with each spoiler replaced by `label`: the plain `body` holds a spoiler's
 * text unhidden, and only `formatted_body` says which part of it is one. Text outside a
 * spoiler stays readable. A reply's fallback quote is left out.
 *
 * A message with no spoiler reads as its `body`. One with a spoiler is read from its HTML by
 * the parser the timeline renders it with, so the two agree on what is hidden.
 */
export function spoilerSafeText(
  content: Readonly<Record<string, unknown>>,
  label: SpoilerLabel = ENGLISH_SPOILER_LABEL,
): string {
  const html = spoilerHtmlOf(content);
  const spoilers = html
    ? new DOMParser()
        .parseFromString(html, 'text/html')
        .body.querySelectorAll('[data-mx-spoiler]')
    : [];
  const body = spoilers[0]?.ownerDocument.body;
  if (!body) {
    const edited = editedContentOf(content);
    // The new content marks no spoiler, but the text the event carries for older clients
    // does: nothing says which part of the new text that was.
    if (edited && namesSpoiler(content['formatted_body'])) return label(null);
    // An edit event's own body opens with `* `, which hides a reply's quote from the strip.
    return stripReplyFallbackText(
      typeof edited?.['body'] === 'string' ? edited['body'] : content['body'],
    );
  }
  // Before a spoiler is replaced, so that one that is a block keeps its own line.
  separateBlocks(body);
  // A spoiler inside another goes with the outer one.
  for (const spoiler of spoilers) {
    spoiler.replaceWith(
      label(
        spoilerReason(spoiler.getAttribute('data-mx-spoiler') ?? '') || null,
      ),
    );
  }
  // Not text the timeline shows: the quote of a reply, and what the sanitizer drops whole.
  for (const hidden of body.querySelectorAll('mx-reply, script, style')) {
    hidden.remove();
  }
  // A custom emoji reads as its shortcode, as it does in the plain body: a sender's text,
  // so cleaned and cut like a reason.
  for (const emoji of body.querySelectorAll('img[data-mx-emoticon][alt]')) {
    emoji.replaceWith(spoilerReason(emoji.getAttribute('alt') ?? ''));
  }
  // One break between lines, with no space at the end of one.
  return (body.textContent ?? '').replace(/[ \t]*\n\s*/g, '\n').trim();
}

/** Puts the breaks and spaces into the text of a parsed message that its layout gives it. */
export function separateBlocks(body: HTMLElement): void {
  for (const block of body.querySelectorAll(BLOCKS)) {
    block.before('\n');
    block.after('\n');
  }
  for (const br of body.querySelectorAll('br')) br.after('\n');
  for (const cell of body.querySelectorAll('td, th, summary')) cell.after(' ');
}

/**
 * {@link spoilerSafeText} of a message already read into the `text` and `html` it shows:
 * `text` as it is, unless a part of `html` is a spoiler.
 */
export function spoilerSafeShownText(
  text: string,
  html: unknown,
  label?: SpoilerLabel,
): string {
  const content = { formatted_body: html };
  return hasSpoiler(content) ? spoilerSafeText(content, label) : text;
}

/** Longest spoiler reason shown, in characters (code points, so an emoji is one). */
const MAX_SPOILER_REASON = 80;

/**
 * C0 and C1 controls other than the whitespace ones (tab to CR, which collapse to a space
 * instead), and the bidi marks, embeddings, overrides and isolates (ALM/LRM/RLM, U+202A–U+202E,
 * U+2066–U+2069): a reason must not reorder the bar's "Spoiler: " prefix or the message text
 * around it. One character per match, so it cannot backtrack.
 */
const SPOILER_REASON_CONTROLS =
  /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A sender's spoiler reason ("the reason (optionally) being in the `data-mx-spoiler`
 * attribute", spec v1.19) as one short line: controls stripped, trimmed, whitespace
 * collapsed, cut to {@link MAX_SPOILER_REASON}. Linear in the attribute's length.
 */
export function spoilerReason(raw: string): string {
  const visible = raw.replace(SPOILER_REASON_CONTROLS, '');
  return Array.from(visible.trim().replace(/\s+/g, ' '))
    .slice(0, MAX_SPOILER_REASON)
    .join('')
    .trimEnd();
}
