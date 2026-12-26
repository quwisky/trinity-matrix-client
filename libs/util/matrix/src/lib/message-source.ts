import { renderMarkdown, type RenderedMarkdown } from './markdown-render';
import {
  mentionedUsers,
  textMessageContent,
  type Mention,
} from './message-content';
import { escapeInlineText } from './message-linkify';
import {
  stripReplyFallbackHtml,
  stripReplyFallbackText,
} from './reply-fallback';

/**
 * The mentions of a sent or held message: each pill in its HTML whose user `m.mentions` names. A
 * reply's quote links its target's author, whom the reply builder mentions by itself.
 */
export function pillMentions(content: Record<string, unknown>): Mention[] {
  const html: unknown = content['formatted_body'];
  const notified = mentionedUsers(content);
  if (typeof html !== 'string' || notified.length === 0) return [];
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

/** `text` kept as typed, for a builder that takes rendered markdown. */
export function renderAsTyped(text: string): RenderedMarkdown {
  return { formatted: false, html: escapeInlineText(text) };
}

/**
 * The text of a message that carries no formatting of its own, only the pills of `mentions`;
 * null when it is formatted.
 */
export function unformattedText(
  content: Readonly<Record<string, unknown>>,
  mentions: readonly Mention[],
): string | null {
  const text = stripReplyFallbackText(content['body']);
  const html = content['formatted_body'];
  if (typeof html !== 'string') return text;
  const { formatted_body: plain } = textMessageContent(
    text,
    { formatted: true, html: escapeInlineText(text) },
    [...mentions],
  ) as { formatted_body?: string };
  return serialized(stripReplyFallbackHtml(html)) === serialized(plain ?? '')
    ? text
    : null;
}

/**
 * Whether an unformatted message holds markdown that was left as typed, as `/plain`, `/shrug`
 * and other clients' plain text do. Call once the markdown engine has loaded.
 */
export function isLeftAsTyped(unformatted: string | null): boolean {
  return unformatted !== null && renderMarkdown(unformatted).formatted;
}

/** The new text of an edit of `original`: markdown, unless the original was left as typed. */
export function renderEdit(
  text: string,
  original: Record<string, unknown>,
  emoticons: ReadonlyMap<string, string>,
): RenderedMarkdown {
  return isLeftAsTyped(unformattedText(original, pillMentions(original)))
    ? renderAsTyped(text)
    : renderMarkdown(text, emoticons);
}

function serialized(html: string): string {
  return new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
}
