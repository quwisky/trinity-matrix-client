import { Marked, Renderer, type Tokens } from 'marked';
import { taskGlyph } from './message-html';
import { escapeHtml } from './message-linkify';

/**
 * GFM task-list markers as text.
 *
 * marked renders `- [x] done` as an `<input type="checkbox">`, which neither the Matrix
 * allowlist nor Angular's carries, so the done state would be lost. A ballot-box glyph keeps it
 * through every client and plain-text fallback. Not an interactive `<input>`: that would mean
 * editing and re-sending the source event on each click.
 */
function checkbox({ checked }: Tokens.Checkbox): string {
  return taskGlyph(checked);
}

/**
 * A markdown image whose source the Matrix allowlist will not carry, rendered as a link.
 *
 * Matrix requires an `mxc:` source, so `![pic](https://x/y.png)` would sanitize to a src-less
 * `<img>`, an empty box, while clients prefer `formatted_body` over the `body` holding the URL.
 *
 * Only `mxc:` stays an `<img>`: `ALLOWED_URI_REGEXP` lists no other scheme, and Matrix accepts
 * none. `data:` only looks carried: DOMPurify's built-in `DATA_URI_TAGS` exception lets it
 * through `<img>` regardless of our regexp, yet it is unrenderable on arrival and puts the
 * whole base64 payload on the wire. The render path allows `blob:`/`data:` on an incoming
 * `<img>`; the send path does not, and this follows the send path.
 */
function image({ href, title, text }: Tokens.Image): string {
  if (/^mxc:/i.test(href)) {
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text)}"${titleAttr}>`;
  }
  // A data: URI is its own payload: neither showable nor linkable, and it must not become the
  // link text either, or the blob goes out as the caption.
  if (/^data:/i.test(href)) {
    return escapeHtml(text || 'image');
  }
  return `<a href="${escapeHtml(href)}">${escapeHtml(text || href)}</a>`;
}

/**
 * A link, with any anchor {@link image} produced inside it unwrapped.
 *
 * `[![badge](https://img/b.svg)](https://target)` makes the image renderer emit an `<a>`
 * inside the link's `<a>`. Nested anchors are not representable in HTML: the parser splits
 * them, and the user's real target is lost. Everything else is marked's own renderer, so URL
 * cleaning stays as marked defines it.
 */
function link(this: Renderer, token: Tokens.Link): string {
  const rendered = Renderer.prototype.link.call(this, token);
  const match = /^(<a\b[^>]*>)([\s\S]*)(<\/a>)$/.exec(rendered);
  if (!match) {
    return rendered;
  }
  const [, open, inner, close] = match;
  return open + inner.replace(/<\/?a\b[^>]*>/g, '') + close;
}

/**
 * How many runs of `*`, `_` or `~` may open bold, italic or strikethrough in one paragraph, list
 * item or table cell. The engine looks for the end of each in all the text after it, so its time
 * grows with the square of their number. Some closing runs count too, such as one between letters.
 */
const MAX_FORMAT_OPENERS = 500;

/**
 * A run that can open formatting: not before a space, and inside a word only if it is not `_`.
 * After a letter and before punctuation it can only close, as in `**term**:`.
 */
const FORMAT_OPENER =
  /(?<![\p{L}\p{N}])([*_~])(?<!\1\1)\1*(?!\1|\s|$)|(?<=[\p{L}\p{N}])([*~])\2*(?=[^\s\p{P}\p{S}])/gu;

/** The text the engine looks for formatting in; without its marks they stay as typed. */
function maskManyFormatMarks(text: string): string {
  const openers = text.match(FORMAT_OPENER)?.length ?? 0;
  return openers > MAX_FORMAT_OPENERS ? text.replace(/[*_~]/g, 'a') : text;
}

/**
 * The composer's markdown engine.
 *
 * A module-local instance, not the global `marked` singleton: `marked.use()` and
 * `marked.setOptions()` mutate process-wide state, so a transitive dependency could change the
 * HTML we send. Every option is set explicitly because marked's defaults are not our contract.
 */
export const markdownEngine = new Marked({
  // Tables, strikethrough, task lists, autolinks; a prerequisite for `breaks`.
  gfm: true,
  // A single newline is a line break, so the plain branch (`white-space: pre-wrap`, with
  // `linkifyText` emitting <br>) and the formatted branch render alike.
  breaks: true,
  pedantic: false,
  // Surface a parse failure as a throw: `silent: true` returns "<p>An error occurred:</p>..."
  // markup, which would then be sent as the message.
  silent: false,
  // parse() must return a string: the whole send path is synchronous.
  async: false,
  renderer: { checkbox, image, link },
  hooks: { emStrongMask: maskManyFormatMarks },
});
