import {
  isRichReply,
  separateBlocks,
  stripReplyFallbackHtml,
  stripReplyFallbackText,
} from '@trinity/util/matrix';

/** What a reader can see or follow that is not in an element's text. */
const SHOWN_ATTRIBUTES = [
  'href',
  'alt',
  'title',
  'data-mx-spoiler',
  'data-mx-maths',
];

/**
 * The text of a message's formatted version, which most clients show in place of its `body`, or
 * null when that says nothing else. The sender writes both, so show it as characters, never as
 * HTML.
 */
export function formattedText(
  content: Readonly<Record<string, unknown>>,
): string | null {
  const { body, format, formatted_body: html } = content;
  if (format !== 'org.matrix.custom.html' || typeof html !== 'string') {
    return null;
  }
  // Only a reply has a quote that other clients leave out. In any other message they show it.
  const isReply = isRichReply(content);
  const text = readableText(isReply ? stripReplyFallbackHtml(html) : html);
  const plain = isReply ? stripReplyFallbackText(body) : body;
  const isSame =
    typeof plain === 'string' && collapseSpace(plain) === collapseSpace(text);
  return text && !isSame ? text : null;
}

function readableText(html: string): string {
  // This document runs and loads nothing. Without the tag, the parser would move a leading
  // title or the like out of the body, and its text would go unread.
  const { body } = new DOMParser().parseFromString(
    `<body>${html}`,
    'text/html',
  );
  // Some clients drop the tag of a template and show what it holds.
  for (
    let template = body.querySelector('template');
    template;
    template = body.querySelector('template')
  ) {
    template.replaceWith(template.content);
  }
  for (const unseen of body.querySelectorAll('script, style')) unseen.remove();
  separateBlocks(body);
  spellOutAttributes(body);
  return (body.textContent ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

function spellOutAttributes(body: HTMLElement): void {
  const selector = SHOWN_ATTRIBUTES.map((name) => `[${name}]`).join();
  // From the inside out, so that a link around an image counts the image's text as its own.
  for (const element of [...body.querySelectorAll(selector)].reverse()) {
    const own = collapseSpace(element.textContent ?? '');
    const values = new Set(
      SHOWN_ATTRIBUTES.map((name) =>
        collapseSpace(element.getAttribute(name) ?? ''),
      ),
    );
    values.delete('');
    values.delete(own);
    if (!values.size) continue;
    const shown = [...values].join(', ');
    element.after(own ? ` (${shown})` : shown);
  }
}

function collapseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
