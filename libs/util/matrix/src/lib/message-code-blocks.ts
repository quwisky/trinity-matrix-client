/** Class on each wrapped line of a code block; the numbering gutter hangs off it. */
const CODE_LINE_CLASS = 'code-line';

/**
 * Lines a block must EXCEED before it is marked for numbering: a gutter on a snippet is noise.
 * The line-number setting's automatic mode (default) shows numbers only past this; "Always"
 * ignores it, in CSS, since a preference must not reach the memoized markup.
 */
const LINE_NUMBER_THRESHOLD = 5;

/**
 * Lines beyond which a single block is left unwrapped entirely. Wrapping runs on every block of
 * every message and a sender controls block size up to the event limit, so past this the block
 * renders normally, without numbers, instead of as thousands of synchronous DOM nodes.
 */
const MAX_NUMBERED_LINES = 500;

/**
 * Lines one message may have wrapped in total. The per-block cap is defeated by splitting (125
 * blocks each one line under it is 62,000 spans and a two-megabyte serialization from a single
 * 64 KiB event, which the sanitised-HTML cache in `message-html.ts` then retains, bounded by
 * entry count rather than bytes), so this bounds their sum.
 */
const MAX_NUMBERED_LINES_PER_MESSAGE = 2_000;

/** `Node.TEXT_NODE`, spelled out because this module never touches a live `Node` global. */
const NODE_TYPE_TEXT = 3;

/** The language a fenced block declares, lowercased, or null when it declares none. */
function fencedLanguage(code: Element): string | null {
  return (
    /(?:^|\s)language-([\w-]+)(?:\s|$)/
      .exec(code.className)?.[1]
      ?.toLowerCase() ?? null
  );
}

/**
 * Prepare every fenced code block for rendering: caption it with the language it declares,
 * and wrap its lines for numbering. Syntax colouring happens at the render leaf, not here (see
 * CodeHighlightDirective in the rooms feature), from DOM nodes after DOMPurify and Angular's own
 * scrub, so nothing it produces can be re-parsed as markup.
 *
 * The caption is an attribute, not an element: `language` is read back by CSS
 * (`pre[language]::after`, see rendered-markdown.scss). Generated content is not part of
 * `textContent`, so an inserted caption node would make a fence-language-only edit read as a
 * text change in the edit-history diff. `data-lang` would be stripped by Angular's `[innerHTML]`
 * sanitizer; `language` is on its allowlist and, unlike `lang`, declares no natural language to
 * screen readers.
 *
 * Captioning runs for every block that declares a language, even without a loaded grammar.
 */
export function renderCodeBlocks(root: ParentNode): void {
  // A per-block cap is defeated by splitting, so line wrapping also has a per-message sum.
  let lineBudget = MAX_NUMBERED_LINES_PER_MESSAGE;
  // Iterate `pre`, not `pre > code[class]`: a bare fence yields a `<code>` with no class, which a
  // code-first query would miss. Captioning is gated on the language separately.
  for (const pre of root.querySelectorAll('pre')) {
    for (const code of pre.querySelectorAll(':scope > code')) {
      const lang = fencedLanguage(code);
      if (lang) {
        pre.setAttribute('language', lang);
      }
      const source = code.textContent ?? '';
      lineBudget -= markCodeLines(code, source, lineBudget);
    }
  }
}

/**
 * Wrap each line of a block in `<span class="code-line">` and record how many there are, so
 * CSS can number them.
 *
 * The numbers are generated content keyed off these wrappers, never text (like the language
 * caption): digits in the DOM would be selectable, land in the clipboard, and be read by the
 * edit-history diff. The wrappers add no characters, so `textContent` is byte-identical.
 *
 * The newlines stay OUTSIDE the wrappers, as siblings: under `pre`'s `white-space: pre` they
 * break the lines, so the wrappers stay inline; block-level wrappers would turn every newline
 * into a blank line.
 *
 * The count goes in `rows`, not an invented attribute: Angular's `[innerHTML]` sanitizer runs
 * again at the render leaf against a fixed allowlist that admits `rows` and `language` but would
 * drop `numbered` or `data-lines`. The threshold is applied here, from the content, not in CSS,
 * because `:has()` is below this app's browser floor and a preference must never reach the
 * markup, which is memoized per message and not per viewer.
 */
function markCodeLines(
  code: Element,
  source: string,
  lineBudget: number,
): number {
  if (!source) {
    return 0;
  }
  // A newline inside a child element would put two visual lines in one wrapper, and the
  // numbering would then lie, so only a block with no element children is wrapped.
  if (code.children.length > 0) {
    return 0;
  }
  const lines = source.split('\n');
  // marked and commonmark put a trailing newline inside `<code>`, so nearly every fence ends
  // with one. Counting it would number a phantom blank row and fire the threshold a line early
  // (a five-line block under a setting labelled "over 5 lines").
  const trailingNewline = source.endsWith('\n');
  const count = trailingNewline ? lines.length - 1 : lines.length;
  // Two bounds, because a sender controls both block size and block count. Decline rather than
  // truncate: half a numbered listing is worse than an unnumbered one.
  if (count > MAX_NUMBERED_LINES || count > lineBudget) {
    return 0;
  }

  const doc = code.ownerDocument;
  const wrapped: Node[] = [];
  let current: Node[] = [];
  const flush = (): void => {
    const line = doc.createElement('span');
    line.className = CODE_LINE_CLASS;
    // An empty wrapper on a blank line is deliberate: it still takes a number.
    line.append(...current);
    wrapped.push(line);
    current = [];
  };

  for (const node of [...code.childNodes]) {
    const text =
      node.nodeType === NODE_TYPE_TEXT ? (node.textContent ?? '') : '';
    if (!text.includes('\n')) {
      current.push(node);
      continue;
    }
    text.split('\n').forEach((segment, index) => {
      if (index > 0) {
        flush();
        wrapped.push(doc.createTextNode('\n'));
      }
      if (segment) {
        current.push(doc.createTextNode(segment));
      }
    });
  }
  // Skipped for a trailing newline: its final segment is empty and flushing it would be the
  // phantom row. The `\n` text node is already emitted, so `textContent` is unchanged.
  if (!trailingNewline) {
    flush();
  }

  code.replaceChildren(...wrapped);
  if (count > LINE_NUMBER_THRESHOLD) {
    // On the `code`, not the `pre`: the Matrix allowlist lets a sender put two `<code>` children
    // in one `<pre>`, so writing to the block would be last-writer-wins and the threshold gate
    // would apply to both from whichever wrote last. This also matches where the counter resets.
    code.setAttribute('rows', String(count));
  }
  return count;
}
