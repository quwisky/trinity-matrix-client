import { renderMarkdown, type RenderedMarkdown } from './markdown-render';
import type { Mention } from './mention-text';
import { pillMentions, textMessageContent } from './message-content';
import { escapeInlineText } from './message-linkify';
import {
  stripReplyFallbackHtml,
  stripReplyFallbackText,
} from './reply-fallback';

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
export function isLeftAsTyped(
  unformatted: string | null,
  mentions: readonly Mention[] = [],
): boolean {
  return (
    unformatted !== null &&
    renderMarkdown(unformatted, undefined, mentions).formatted
  );
}

/** The new text of an edit of `original`, which mentions `mentions`: markdown, unless the original was left as typed. */
export function renderEdit(
  text: string,
  original: Record<string, unknown>,
  emoticons: ReadonlyMap<string, string>,
  mentions: readonly Mention[],
): RenderedMarkdown {
  const before = pillMentions(original);
  return isLeftAsTyped(unformattedText(original, before), before)
    ? renderAsTyped(text)
    : renderMarkdown(text, emoticons, mentions);
}

function serialized(html: string): string {
  return new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
}
