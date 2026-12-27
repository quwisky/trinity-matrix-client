import type { Marked, Token } from 'marked';
import { Observable, defer, from, of } from 'rxjs';
import { replaceNamePunctuation, type Mention } from './mention-text';
import { sanitizeOutgoingHtml } from './message-html';
import { escapeHtml } from './message-linkify';
import { trimTrailing } from './trim-trailing';
import { SHORTCODE_CHARACTERS, SHORTCODE_JOINER } from './shortcode';

/** Result of rendering composer markdown to sanitized HTML. */
export interface RenderedMarkdown {
  /** True when the markdown actually added formatting (else send/store as plain text). */
  formatted: boolean;
  /** Sanitized HTML for `formatted_body`. */
  html: string;
}

let engine: Marked | null = null;
let loading: Promise<void> | null = null;

/**
 * Loads the markdown engine, which is kept out of the initial bundle. Must resolve before
 * {@link renderMarkdown} is called. A failed load is retried on the next call.
 */
export function loadMarkdownRenderer(): Promise<void> {
  return (loading ??= import('./markdown-engine').then(
    (module) => {
      engine = module.markdownEngine;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  ));
}

/**
 * Completes once {@link renderMarkdown} can be called. Emits synchronously when the engine is
 * already loaded, so a send path that waits on it keeps its ordering.
 */
export function whenMarkdownReady(): Observable<void> {
  return defer(() => (engine ? of(undefined) : from(loadMarkdownRenderer())));
}

/**
 * The engine's block tokens for `text`, as {@link renderMarkdown} reads it. Each token's `raw`
 * is its exact source. Throws when the engine is not loaded.
 */
export function lexMarkdown(text: string): Token[] {
  if (!engine) {
    throw new Error('lexMarkdown called before loadMarkdownRenderer');
  }
  return engine.lexer(text);
}

/**
 * The engine's inline tokens for `text`, read as the text of one paragraph: a line that would
 * start a list, a heading or a link definition is text here. Throws when the engine is not
 * loaded.
 */
export function lexMarkdownInline(text: string): Token[] {
  if (!engine) {
    throw new Error('lexMarkdownInline called before loadMarkdownRenderer');
  }
  return engine.Lexer.lexInline(text, engine.defaults);
}

/** A run of at least this many spaces between two other characters is shielded. */
const SHIELDED_RUN = 32;
/** Private-use characters that stand in for a shielded run: open, close, and ten digits. */
const SHIELD_OPEN = '\uE000';
const SHIELD_CLOSE = '\uE001';
const SHIELD_DIGIT_ZERO = 0xe010;
const SHIELD_CHARS = /[\uE000-\uE01F]/;
const SHIELD_MARK = /\uE000([\uE010-\uE019]+)\uE001/g;

/**
 * Stand in for long runs of spaces between two words before marked sees them.
 *
 * marked's inline text rule looks ahead for "two or more spaces, then a newline" at every
 * position, so a run of n spaces costs O(n^2) on every composer-preview keystroke. The run
 * becomes a space, a private-use mark naming it, and a space, and is restored verbatim in the
 * HTML; the two real spaces keep neighbour-sensitive rules (emphasis flanking, autolinks)
 * working. Runs at line start (indentation, code blocks) or before a newline (hard break), and
 * text already holding a shield character, are left to marked. A scan, not a regex:
 * ` {32,}(?=\S)` is itself quadratic on a run that ends in a newline.
 */
function shieldSpaceRuns(
  text: string,
): { text: string; runs: number[] } | null {
  if (SHIELD_CHARS.test(text)) {
    return null;
  }
  const runs: number[] = [];
  let out = '';
  let copied = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 0x20) continue;
    let end = i;
    while (end < text.length && text.charCodeAt(end) === 0x20) end++;
    const before = i > 0 ? text[i - 1] : '\n';
    const after = end < text.length ? text[end] : '\n';
    if (
      end - i >= SHIELDED_RUN &&
      before !== '\n' &&
      before !== '\r' &&
      after !== '\n' &&
      after !== '\r'
    ) {
      out += `${text.slice(copied, i)} ${SHIELD_OPEN}${shieldIndex(runs.length)}${SHIELD_CLOSE} `;
      runs.push(end - i - 2);
      copied = end;
    }
    i = end - 1;
  }
  return runs.length ? { text: out + text.slice(copied), runs } : null;
}

/** A run's index in private-use digits, so nothing marked reads as text touches it. */
function shieldIndex(index: number): string {
  return [...String(index)]
    .map((d) => String.fromCharCode(SHIELD_DIGIT_ZERO + Number(d)))
    .join('');
}

/** Put each shielded run back, wherever marked placed its mark. */
function restoreSpaceRuns(html: string, runs: readonly number[]): string {
  return html.replace(SHIELD_MARK, (_, digits: string) => {
    const index = Number(
      [...digits].map((d) => d.charCodeAt(0) - SHIELD_DIGIT_ZERO).join(''),
    );
    return ' '.repeat(runs[index] ?? 0);
  });
}

/**
 * A mentioned name's punctuation, as private-use characters that marked reads as letters: each
 * ASCII character moved up by {@link NAME_SHIELD}. Backslashes would not do, as code and
 * addresses keep them. The message's own characters of that range get {@link OWN_CHAR} before
 * them, so they are told apart.
 */
const NAME_SHIELD = 0xe200;
const OWN_CHAR = '\uE280';
/** A shielded or own character, as it is or percent-encoded in an address. */
const SHIELDED_NAME_CHAR =
  /(\uE280|%EE%8A%80)?([\uE221-\uE280]|%EE%88%[AB][0-9A-F]|%EE%89%[89AB][0-9A-F]|%EE%8A%80)/g;

function shieldNames(text: string, mentions: readonly Mention[]): string {
  if (!mentions.length) return text;
  const markOwn = (value: string) =>
    value.replace(/[\uE221-\uE280]/g, `${OWN_CHAR}$&`);
  return replaceNamePunctuation(
    markOwn(text),
    mentions.map((mention) => ({
      ...mention,
      display: markOwn(mention.display),
    })),
    (char) => String.fromCharCode(char.charCodeAt(0) + NAME_SHIELD),
  );
}

function restoreNames(html: string): string {
  return html.replace(
    SHIELDED_NAME_CHAR,
    (_, own: string | undefined, found: string) => {
      if (own) return found;
      const isEncoded = found.startsWith('%');
      const shielded = isEncoded ? decodeURIComponent(found) : found;
      if (shielded > '\uE27E') return found;
      const char = String.fromCharCode(shielded.charCodeAt(0) - NAME_SHIELD);
      return isEncoded ? encodeURI(char) : escapeHtml(char);
    },
  );
}

/** A `:shortcode:` candidate; the closing colon is a lookahead, so it may also open the next. */
const SHORTCODE = new RegExp(`:([${SHORTCODE_CHARACTERS}]{1,100})(?=:)`, 'g');
/** A `:shortcode:` at the start of a string. */
const LEADING_SHORTCODE = new RegExp(`^:([${SHORTCODE_CHARACTERS}]{1,100}):`);

/**
 * Each known `:shortcode:` outside code as an MSC2545 inline image. Runs before the outgoing
 * sanitizer, which drops any whose url is not `mxc:` back to its alt text.
 */
function inlineEmoticons(
  html: string,
  emoticons: ReadonlyMap<string, string>,
): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('code, pre')) texts.push(node as Text);
  }
  for (const text of texts) {
    const parts: (string | Node)[] = [];
    let copied = 0;
    for (const match of text.data.matchAll(SHORTCODE)) {
      const url = emoticons.get(match[1]);
      // Overlap: this opening colon closed the previous code.
      if (!url || match.index < copied) continue;
      const code = `:${match[1]}:`;
      const before = text.data[match.index - 1] ?? '';
      const rest = text.data.slice(match.index + code.length);
      // A boundary on both sides, so `10:30:45` stays text; adjacent known codes share one.
      if (SHORTCODE_JOINER.test(before) && match.index !== copied) continue;
      if (
        SHORTCODE_JOINER.test(rest.charAt(0)) &&
        !emoticons.has(LEADING_SHORTCODE.exec(rest)?.[1] ?? '')
      ) {
        continue;
      }
      const image = doc.createElement('img');
      image.setAttribute('data-mx-emoticon', '');
      image.setAttribute('src', url);
      image.setAttribute('alt', code);
      image.setAttribute('title', code);
      image.setAttribute('height', '32');
      parts.push(text.data.slice(copied, match.index), image);
      copied = match.index + code.length;
    }
    if (copied > 0) text.replaceWith(...parts, text.data.slice(copied));
  }
  return doc.body.innerHTML;
}

/**
 * Render composer markdown to sanitized HTML. `formatted` is false when the HTML
 * carries no formatting beyond the plain text, so the caller can send plain text.
 * `emoticons` maps a shortcode to its mxc url; each known `:shortcode:` becomes an inline image.
 * The names of `mentions` are kept as they are written, whatever markdown would read in them.
 * Throws when the engine is not loaded: a plain-text fallback would silently drop formatting.
 */
export function renderMarkdown(
  text: string,
  emoticons: ReadonlyMap<string, string> = new Map(),
  mentions: readonly Mention[] = [],
): RenderedMarkdown {
  if (!engine) {
    throw new Error('renderMarkdown called before loadMarkdownRenderer');
  }
  let rendered: string;
  const source = shieldNames(text, mentions);
  try {
    const shielded = shieldSpaceRuns(source);
    rendered = shielded
      ? restoreSpaceRuns(
          engine.parse(shielded.text, { async: false }),
          shielded.runs,
        )
      : engine.parse(source, { async: false });
  } catch {
    return { formatted: false, html: '' };
  }
  const withEmoticons =
    emoticons.size > 0 ? inlineEmoticons(rendered, emoticons) : rendered;
  const html = sanitizeOutgoingHtml(
    source === text ? withEmoticons : restoreNames(withEmoticons),
  );
  // Input whose every construct the allowlist strips (an HTML comment, a lone <script>)
  // sanitizes to nothing; an empty formatted_body is worse than plain text. Callers check `html`
  // as well as `formatted`: a message with a mention takes the rich branch regardless, and an
  // empty formatted_body renders as a blank message, since every client (Element included)
  // prefers it over `body`.
  if (html.trim() === '') {
    return { formatted: false, html: '' };
  }
  return {
    formatted:
      normaliseForCompare(htmlToText(html)) !== normaliseForCompare(text),
    html,
  };
}

/**
 * `text` with the backslashes that keep the names of `mentions` whole for a reader that does not
 * know them, or `text` itself where they would show, such as in code.
 */
export function escapeMentionNames(
  text: string,
  mentions: readonly Mention[],
): string {
  const escaped = replaceNamePunctuation(text, mentions, (char) => `\\${char}`);
  return escaped === text ||
    renderMarkdown(escaped).html ===
      renderMarkdown(text, undefined, mentions).html
    ? escaped
    : text;
}

/**
 * Plain-text content of an HTML string, with `<br>` restored as a newline.
 *
 * Load-bearing: `textContent` drops `<br>`, so under `breaks: true` every multi-line plain
 * message would compare as rewritten by markdown and be sent as HTML.
 */
function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const br of doc.body.querySelectorAll('br')) {
    br.replaceWith(doc.createTextNode('\n'));
  }
  return doc.body.textContent ?? '';
}

/**
 * The form both sides of the "did markdown add anything?" comparison are reduced to, with
 * cosmetic whitespace levelled out: CRLF, trailing spaces (markdown's two-space hard break),
 * and runs of blank lines. `body` always carries the author's exact text.
 */
function normaliseForCompare(value: string): string {
  // Trailing blanks are trimmed by a linear walk, not `/[ \t]+$/gm`, which is quadratic on a
  // long blank run that does not end its line. The capture group keeps the separators at odd
  // indexes: the multiline `$` line terminators left once CR is folded into LF.
  const lines = value.replace(/\r\n?/g, '\n').split(/([\n\u2028\u2029])/);
  return lines
    .map((part, index) => (index % 2 === 0 ? trimTrailing(part, ' \t') : part))
    .join('')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
