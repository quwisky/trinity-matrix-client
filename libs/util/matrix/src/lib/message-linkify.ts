/**
 * Sentence punctuation that is left outside a URL when it ends the match. `>` can never
 * be captured by the URL pattern's `[^\s<>"']+`; it stays to keep the original set.
 */
const TRAILING_URL_PUNCTUATION = '.,;:!?)]}>';

const OPENING_BRACKET: ReadonlyMap<string, string> = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
]);

/**
 * `url` without trailing sentence punctuation, in time linear in the URL length. A closing
 * bracket stays when the URL opens it, as in `/wiki/Rust_(programming_language)`.
 */
export function trimTrailingUrlPunctuation(url: string): string {
  const unopened = new Map<string, number>();
  for (const [closing, opening] of OPENING_BRACKET) {
    unopened.set(closing, countOf(url, closing) - countOf(url, opening));
  }
  let end = url.length;
  while (end > 0 && TRAILING_URL_PUNCTUATION.includes(url[end - 1])) {
    const last = url[end - 1];
    const extra = unopened.get(last);
    if (extra !== undefined) {
      if (extra <= 0) break;
      unopened.set(last, extra - 1);
    }
    end--;
  }
  return url.slice(0, end);
}

function countOf(text: string, character: string): number {
  return text.split(character).length - 1;
}

/**
 * Turn a plain-text body into HTML with clickable links: HTML-escape the text, wrap each
 * http(s) URL in an `<a>`, and keep newlines as `<br>`. Returns `null` when the text has
 * no URL, so a plain message keeps its lighter (pre-wrap) text rendering. Trailing
 * sentence punctuation is left outside the link. Used so a bare URL is clickable even
 * when the sender delivered it as plain text (no formatted_body).
 */
export function linkifyText(text: string): string | null {
  // A local regex — its `lastIndex` advances across the loop and resets per call.
  const re = /https?:\/\/[^\s<>"']+/g;
  let hasLink = false;
  let html = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const whole = match[0];
    const url = trimTrailingUrlPunctuation(whole);
    const trailing = whole.slice(url.length);
    const safeUrl = escapeHtml(url);
    html +=
      escapeHtml(text.slice(lastIndex, match.index)) +
      `<a href="${safeUrl}">${safeUrl}</a>` +
      escapeHtml(trailing);
    lastIndex = match.index + whole.length;
    hasLink = true;
  }
  if (!hasLink) {
    return null;
  }
  return (html + escapeHtml(text.slice(lastIndex))).replace(/\n/g, '<br>');
}

/** The first http(s) URL in `text` (trailing sentence punctuation trimmed), or null. */
export function firstUrl(text: string): string | null {
  const match = /https?:\/\/[^\s<>"']+/.exec(text);
  if (!match) {
    return null;
  }
  return trimTrailingUrlPunctuation(match[0]);
}

/** Escape text for safe interpolation into the `<mx-reply>` HTML fallback. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
