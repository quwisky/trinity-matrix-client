import {
  isWellFormedUserId,
  parseMatrixLink,
  separateBlocks,
  stripReplyFallbackHtml,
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
 * null when that says the same. The sender writes both, so show it as characters, never as HTML.
 */
export function formattedText(
  content: Readonly<Record<string, unknown>>,
): string | null {
  const { body, format, formatted_body: html } = content;
  if (format !== 'org.matrix.custom.html' || typeof html !== 'string') {
    return null;
  }
  const whole = readableText(html);
  // Trinity's timeline cuts the quote out of a reply before it reads the HTML, so a crafted
  // quote can make it show text that is not in the whole.
  const withoutQuote = readableText(stripReplyFallbackHtml(html));
  const text = collapseSpace(whole).includes(collapseSpace(withoutQuote))
    ? whole
    : `${whole}\n${withoutQuote}`.trim();
  const isSame =
    typeof body === 'string' && collapseSpace(body) === collapseSpace(text);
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
      SHOWN_ATTRIBUTES.filter(
        (name) => name !== 'href' || !isMention(element),
      ).map((name) => collapseSpace(element.getAttribute(name) ?? '')),
    );
    values.delete('');
    values.delete(own);
    if (!values.size) continue;
    const shown = [...values].join(', ');
    element.after(own ? ` (${shown})` : shown);
  }
}

/** Its address is left out, or nearly every message with a mention would differ from its `body`. */
function isMention(link: Element): boolean {
  const target = parseMatrixLink(link.getAttribute('href') ?? '');
  return target?.kind === 'user' && isWellFormedUserId(target.userId);
}

export function collapseSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
