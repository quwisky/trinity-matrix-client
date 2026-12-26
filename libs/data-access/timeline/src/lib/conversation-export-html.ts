import { Observable } from 'rxjs';
import {
  escapeHtml,
  linkifyText,
  policyDisplayText,
  sanitizeMatrixHtmlUncached,
  stripReplyFallbackText,
} from '@trinity/util/matrix';
import type { ExportedMessage } from './conversation-export';
import {
  hasControls,
  inline,
  isoTime,
  withoutControls,
  type ExportedRoom,
  type ExportTextLabels,
} from './conversation-export-format';

/** The fixed words of the HTML format, in the language of the export. */
export interface ExportHtmlLabels extends ExportTextLabels {
  /** The language of the labels, as a BCP 47 tag: the page's `lang` and its day headings. */
  readonly lang: string;
  /** The chosen range, as a phrase. */
  readonly range: string;
  /** Precedes the time the file was written. */
  readonly exported: string;
  readonly timesUtc: string;
  /** Precedes the sender and the opening words of the message answered. */
  readonly replyTo: string;
  /** Stands for an answered message outside the export. */
  readonly replyMissing: string;
  /** Precedes an attachment's file name and type. */
  readonly attachment: string;
  /** Written on a spoiler's cover, and stands for a quoted message that holds one. */
  readonly spoiler: string;
  /** Stands for an image in a message whose sender did not describe it. */
  readonly image: string;
}

/**
 * Everything a message wrote sits in a `.msg` block, ruled off on its left and set in from
 * the sender line and the reply quote, and the page's own headings are styled only as
 * children of `body`: a message that writes a heading, a rule, a name or a quote cannot pass
 * for a day, another sender or the page's own quote.
 * A sender line is one row: a long user ID wraps inside its own column, and the name never
 * wraps, gives way first and is cut short, so no name can push words onto a line of their
 * own that reads as a second sender. A reply
 * quote is one line too, and an article clips what would paint over its neighbours.
 * A spoiler's text is hidden, not painted over, so a forced-colours mode cannot show it; it
 * shows while hovered, pressed or focused, and never in print. There is no script to do it.
 */
const STYLE = `
:root{color-scheme:light dark;--fg:#1c1e21;--muted:#5f6670;--bg:#fff;--line:#d9dde3;--soft:#f2f4f7;--link:#0b5fc4}
@media (prefers-color-scheme:dark){:root{--fg:#e6e8eb;--muted:#9aa3ad;--bg:#15171a;--line:#30353c;--soft:#1f2328;--link:#7ab7ff}}
body{margin:0 auto;max-width:48rem;padding:1.5rem 1rem;background:var(--bg);color:var(--fg);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
body>h1{margin:0;font-size:1.5rem}
body>h2{margin:2rem 0 .5rem;padding-bottom:.25rem;border-bottom:1px solid var(--line);color:var(--muted);font-size:.875rem}
a[href]{color:var(--link)}
.meta,time,.note,.reply,a.reply,.edited,.to{color:var(--muted);font-size:.8125rem}
article{margin:.75rem 0;break-inside:avoid;overflow:clip}
header{display:flex;align-items:baseline;gap:.35rem}
.id{flex:0 1 auto;min-width:0}
time{flex:none}
.name{flex:0 1000 auto;min-width:0;overflow:hidden;color:var(--muted);font-size:.8125rem;text-overflow:ellipsis;white-space:nowrap}
article:target{background:var(--soft)}
.msg{margin:.125rem 0 0 .25rem;padding-left:.75rem;border-left:3px solid var(--line)}
.msg :is(h1,h2,h3,h4,h5,h6){margin:.25rem 0;border:0;color:inherit;font-size:1rem}
.msg hr{margin:.25rem 0;border:0;border-top:1px dashed var(--line)}
.note{font-style:italic}
.plain{white-space:pre-wrap}
.reply{display:block;margin-left:.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.reply:focus-visible{outline-offset:-2px}
.to{display:inline-block;text-decoration:none}
.to b{color:var(--fg)}
.body :is(sub,sup){font-size:.75rem}
.body p{margin:.25rem 0}
.body blockquote{margin:.25rem 0;padding-left:.75rem;border-left:3px solid var(--line);color:var(--muted)}
.body pre,.body code{background:var(--soft);border-radius:4px;font:.875rem/1.4 ui-monospace,monospace}
.body pre{padding:.5rem;white-space:pre-wrap}
.body table{border-collapse:collapse}
.body td,.body th{padding:.125rem .5rem;border:1px solid var(--line)}
.mx-spoiler{padding:0 .25rem;border:1px solid var(--muted);border-radius:3px;background:var(--soft)}
.mx-spoiler::before{content:attr(data-cover) " ";color:var(--muted);font-size:.8125rem}
.mx-spoiler:not(:hover):not(:focus-within):not(:active)>span{visibility:hidden}
@media print{body{max-width:none}a{color:inherit}.mx-spoiler>span{visibility:hidden!important}}
`;

/**
 * The SHA-256 of {@link STYLE}, which a test recomputes: change both together. A constant,
 * as the browser can digest only in a secure context and the policy must not depend on one.
 */
const STYLE_HASH = 'ivbtwEQ4ndfODfioyPI4FYamSA3920NV+coFpQJNBNc=';

/**
 * The file is opened from `file://` and holds other people's content, so beyond the
 * sanitiser the page itself may run no script, load nothing and submit nothing, and apply
 * no style but {@link STYLE}.
 */
const CONTENT_SECURITY_POLICY = `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; base-uri 'none'; form-action 'none'`;

const ATTACHMENT_TYPES = new Set(['m.image', 'm.video', 'm.audio', 'm.file']);
const QUOTE_LENGTH = 140;
/** The most of a display name a sender line shows, in characters. */
const NAME_LENGTH = 60;
/** The longest user ID the specification allows; a longer one is cut. */
const USER_ID_LENGTH = 255;
/** Letters that draw nothing, which the helper below does not count as space. */
const BLANK_LETTERS = /[\u115f\u1160\u2800\u3164\uffa0]/g;

/**
 * A display name as a sender line shows it: short, and with nothing unseen in it. None when
 * only marks that sit on other letters are left, or when it is the user ID over again.
 */
function shownName(message: ExportedMessage): string | null {
  const name = policyDisplayText(
    message.senderName?.replace(BLANK_LETTERS, ' '),
    NAME_LENGTH,
  );
  return name && /[^\p{M}\s]/u.test(name) && name !== message.sender
    ? name
    : null;
}

/** A space in a user ID is drawn as a mark: what follows it could read as another ID. */
const shownId = (userId: string): string =>
  isolated(inline(userId).slice(0, USER_ID_LENGTH).replace(/\s/gu, '\u2420'));
/** Messages written between two pauses that let the page draw and a cancel land. */
const MESSAGES_PER_TURN = 500;

const LINK_REL = 'noopener noreferrer';
/** What a link in the file may open; the sanitiser also passes `ftp:` and `magnet:`. */
const LINK_SCHEME = /^(?:https?|mailto):/i;

const stringOf = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/** Escaped text that can neither break out of its place nor reorder what is around it. */
const isolated = (value: string): string =>
  `<bdi>${escapeHtml(inline(value))}</bdi>`;

function parsedUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * A link for a page that routes none: null unless a browser should open it, without the
 * name and password an address can carry before its host, which read as the host.
 */
function linkTarget(href: string, appHost: string | undefined): string | null {
  const url = LINK_SCHEME.test(href) ? parsedUrl(href) : null;
  if (!url) return null;
  if (url.protocol === 'mailto:') return url.href;
  // The sanitiser resolves an address like `https:page` against the app's own, which would
  // put where the exporter runs Trinity into the file.
  if (url.host === appHost) return null;
  url.username = '';
  url.password = '';
  return url.href;
}

/**
 * Whether `words`, a link's whole text, name the address it opens. The host must be written
 * as it is opened, so a lookalike spelled in another alphabet or a name before the host
 * never passes; the letter case of scheme and host, a default port and how a path's letters
 * are encoded may differ, as they do when an address is typed.
 */
function saysTarget(words: string, target: string): boolean {
  if (target.startsWith('mailto:')) {
    return words === target || `mailto:${words}` === target;
  }
  const typed = parsedUrl(words);
  const written = /^https?:\/\/([^/?#\\]*)/i.exec(words)?.[1];
  if (!typed || written === undefined) return false;
  const host = written
    .toLowerCase()
    .replace(typed.protocol === 'https:' ? /:443$/ : /:80$/, '');
  return host === parsedUrl(target)?.host && typed.href === target;
}

/** Elements that end a line of text; what lies past one is not beside a link. */
const LINE_ENDS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BODY',
  'BR',
  'CAPTION',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HR',
  'LI',
  'OL',
  'P',
  'PRE',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TH',
  'THEAD',
  'TR',
  'UL',
]);
/** How far beside a link to read: enough for closing punctuation and one more letter. */
const BESIDE_LENGTH = 8;
/** How far to go on reading while nothing but punctuation has been met. */
const BESIDE_PUNCTUATION_LENGTH = 64;
const ONLY_PUNCTUATION = /^[\p{P}\p{S}]*$/u;

/**
 * A node's text as a reader meets it beside a link: without the format characters no reader
 * sees, and without the spaces set as subscript or superscript, which nest down to no width.
 */
function textAsRead(node: Node): string {
  const text = (node.textContent ?? '').replace(/\p{Cf}/gu, '');
  const small =
    node.parentElement?.closest('sub, sup') ??
    (node.nodeType === Node.ELEMENT_NODE &&
      ((node as Element).matches('sub, sup') ||
        (node as Element).querySelector('sub, sup')));
  return small ? text.replace(/\s/gu, '') : text;
}

/**
 * The text that touches `anchor` in its line, after it or before it. Read across the
 * elements that sit in the line with it, and past any run of punctuation.
 */
function textBeside(anchor: Element, after: boolean): string {
  let beside = '';
  let node: Node = anchor;
  while (
    beside.length < BESIDE_LENGTH ||
    (beside.length < BESIDE_PUNCTUATION_LENGTH && ONLY_PUNCTUATION.test(beside))
  ) {
    let next = after ? node.nextSibling : node.previousSibling;
    while (!next) {
      const parent: Node | null = node.parentNode;
      if (!parent || LINE_ENDS.has(parent.nodeName)) return beside;
      node = parent;
      next = after ? node.nextSibling : node.previousSibling;
    }
    node = next;
    if (LINE_ENDS.has(node.nodeName)) return beside;
    const text = textAsRead(node);
    beside = after ? beside + text : text + beside;
  }
  return beside;
}

/**
 * Whether a link stands apart from the text around it. Letters glued to its end would read
 * as more of its host, and ones glued to its start as an address it belongs to. Only the
 * end of the line, an ASCII space and sentence punctuation before one of those part it:
 * a no-break or thin space looks like no space at all.
 */
function standsApart(anchor: Element): boolean {
  return (
    /^[.,;:!?)\]}>'"»”’…]*(?:[ \t\n\r\f]|$)/.test(textBeside(anchor, true)) &&
    /(?:^|[ \t\n\r\f])[(\[{<'"«“‘]*$/.test(textBeside(anchor, false))
  );
}

/**
 * Message HTML from the timeline's sanitiser, for a page with nothing to resolve an image,
 * route a link or reveal a spoiler. Parsed by DOMParser, whose document runs and loads
 * nothing.
 */
function standalone(html: string, labels: ExportHtmlLabels): string {
  if (!/<(?:img|a)\b|mx-(?:spoiler|unnamed)/.test(html) && !hasControls(html)) {
    return html;
  }
  const doc = new DOMParser().parseFromString(
    `<!doctype html><body>${html}`,
    'text/html',
  );
  for (const image of doc.querySelectorAll(
    'img, .mx-unnamed-image, .mx-unnamed-emoji',
  )) {
    image.replaceWith(image.getAttribute('alt')?.trim() || `[${labels.image}]`);
  }
  const texts = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    text.nodeValue = withoutControls(text.nodeValue ?? '');
  }
  // A link with no words gives way to the space it held, before any link is judged by
  // what stands beside it.
  for (const anchor of doc.querySelectorAll('a')) {
    if (!(anchor.textContent ?? '').trim()) {
      anchor.replaceWith(...anchor.childNodes);
    }
  }
  const appHost = parsedUrl(document.baseURI)?.host;
  for (const anchor of doc.querySelectorAll('a')) {
    const target = linkTarget(anchor.getAttribute('href') ?? '', appHost);
    const words = (anchor.textContent ?? '').trim();
    anchor.removeAttribute('target');
    // The page writes the address after the link instead.
    anchor.removeAttribute('title');
    // An address reads left to right: letters of a right-to-left script in it or around it
    // would otherwise reorder its parts, and the last could read as the host.
    anchor.setAttribute('dir', 'ltr');
    if (!target) {
      anchor.removeAttribute('href');
      continue;
    }
    anchor.setAttribute('href', target);
    anchor.setAttribute('rel', LINK_REL);
    // A link's words are its sender's, so where it leads is written after it. Not when the
    // words are that address, with nothing nested to hide part of them and nothing beside
    // them to add to it, nor after a mention, whose words are the sanitiser's.
    const honest =
      anchor.childElementCount === 0 &&
      saysTarget(words, target) &&
      standsApart(anchor);
    if (!honest && !anchor.classList.contains('mention')) {
      // The arrow and the host in the page's own style: a message can write an address in
      // brackets, but it has no class to give it this look.
      const url = new URL(target);
      const host = doc.createElement('b');
      host.textContent = url.host || url.pathname;
      const shown = doc.createElement('small');
      shown.className = 'to';
      shown.setAttribute('dir', 'ltr');
      shown.append('\u2192 ', host, url.host ? ` ${target}` : '');
      anchor.after(' ', shown);
    }
  }
  for (const spoiler of doc.querySelectorAll('.mx-spoiler')) {
    const hidden = doc.createElement('span');
    hidden.append(...spoiler.childNodes);
    spoiler.append(hidden);
    const reason = spoiler.getAttribute('label');
    const cover = reason ? `${labels.spoiler}: ${reason}` : labels.spoiler;
    spoiler.setAttribute('data-cover', cover);
    spoiler.removeAttribute('label');
    // With no script it is no button: focus alone shows what the named group holds.
    spoiler.setAttribute('role', 'group');
    spoiler.setAttribute('aria-label', cover);
  }
  return doc.body.innerHTML;
}

/**
 * `html` without the quote a reply carries for clients that show none, however its tag is
 * written and however many there are: the sanitiser drops the tag and keeps its words.
 */
function withoutReplyFallback(html: string): string {
  if (!/<mx-reply/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(
    `<!doctype html><body>${html}`,
    'text/html',
  );
  for (const quote of doc.querySelectorAll('mx-reply')) quote.remove();
  return doc.body.innerHTML;
}

function textHtml(
  content: Readonly<Record<string, unknown>>,
  isReply: boolean,
  labels: ExportHtmlLabels,
): string {
  const formatted =
    content['format'] === 'org.matrix.custom.html'
      ? stringOf(content['formatted_body'])
      : '';
  if (formatted) {
    // A thread's fallback quote too, which `isReply` does not cover.
    const own = sanitizeMatrixHtmlUncached(withoutReplyFallback(formatted));
    return `<div class="body" dir="auto">${standalone(own, labels)}</div>`;
  }
  const body = stringOf(content['body']);
  const text = withoutControls(isReply ? stripReplyFallbackText(body) : body);
  // The same pass as message HTML, so a typed address is held to the same rule as a link.
  const linked = standalone(linkifyText(text) ?? escapeHtml(text), labels);
  return `<div class="body plain" dir="auto">${linked}</div>`;
}

const note = (label: string): string =>
  `<div class="note">${escapeHtml(label)}</div>`;

function bodyHtml(message: ExportedMessage, labels: ExportHtmlLabels): string {
  if (message.state === 'redacted') return note(labels.redacted);
  if (message.state === 'deleted-event') return note(labels.deletedEvent);
  if (message.state === 'undecryptable') return note(labels.undecryptable);
  const content = message.content ?? {};
  const isReply = message.replyTo !== undefined;
  const edited =
    message.state === 'edited'
      ? `<span class="edited">${escapeHtml(labels.edited)}</span>`
      : '';
  const msgtype = stringOf(content['msgtype']);
  if (ATTACHMENT_TYPES.has(msgtype)) {
    const body = stringOf(content['body']);
    const name = stringOf(content['filename']) || body;
    const info = content['info'];
    const type =
      (typeof info === 'object' &&
        info !== null &&
        stringOf((info as Record<string, unknown>)['mimetype'])) ||
      msgtype.slice(2);
    // With a file name of its own, the body is the caption.
    const caption = name === body ? '' : textHtml(content, isReply, labels);
    return `<div class="file">${escapeHtml(labels.attachment)}: ${isolated(name)} (${isolated(type)})</div>${caption}${edited}`;
  }
  if (typeof content['body'] !== 'string') {
    return note(`[${inline(message.type)}]`) + edited;
  }
  return textHtml(content, isReply, labels) + edited;
}

/** A link to the answered message with its opening words, which never show a spoiler. */
function replyHtml(
  target: { readonly index: number; readonly message: ExportedMessage },
  labels: ExportHtmlLabels,
): string {
  const { message, index } = target;
  const content = message.content;
  let quote: string;
  if (!content) {
    quote =
      message.state === 'undecryptable'
        ? labels.undecryptable
        : labels.redacted;
  } else if (/data-mx-spoiler/i.test(stringOf(content['formatted_body']))) {
    quote = labels.spoiler;
  } else {
    const words = [
      ...stripReplyFallbackText(content['body']).replace(/\s+/g, ' ').trim(),
    ];
    quote =
      words.length > QUOTE_LENGTH
        ? `${words.slice(0, QUOTE_LENGTH).join('')}…`
        : words.join('');
  }
  const who = shownName(message);
  return `<a class="reply" href="#m${index}">${escapeHtml(labels.replyTo)} ${who ? isolated(who) : shownId(message.sender)}${quote ? `: ${isolated(quote)}` : ''}</a>`;
}

const nextTurn = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve));

/**
 * One page that needs nothing else to open: the room and range, then the messages by UTC
 * day. Message HTML passes the timeline's sanitiser and everything else is escaped; the
 * page's own policy forbids script, loading and forms on top of that.
 *
 * Cold, and emits the page once. Sanitising tens of thousands of messages takes seconds, so
 * it pauses every {@link MESSAGES_PER_TURN}; unsubscribing stops it at the next pause.
 */
export function exportAsHtml(
  room: ExportedRoom,
  messages: readonly ExportedMessage[],
  labels: ExportHtmlLabels,
  exportedAt: number,
  /** Told at each pause how many messages are written. */
  onProgress: (written: number) => void = () => undefined,
): Observable<string> {
  return new Observable((subscriber) => {
    const write = async (): Promise<void> => {
      const dayName = new Intl.DateTimeFormat(labels.lang, {
        dateStyle: 'full',
        timeZone: 'UTC',
      });
      const byId = new Map(
        messages.map((message, index) => [message.eventId, { message, index }]),
      );
      const articles: string[] = [];
      let openDay: string | null = null;
      for (const [index, message] of messages.entries()) {
        if (index > 0 && index % MESSAGES_PER_TURN === 0) {
          onProgress(index);
          await nextTurn();
          if (subscriber.closed) return;
        }
        const iso = isoTime(message.ts);
        const day = iso.slice(0, 10);
        const heading =
          day === openDay
            ? ''
            : `<h2>${escapeHtml(day === '?' ? day : dayName.format(message.ts))}</h2>\n`;
        openDay = day;
        const answered =
          message.replyTo === undefined ? undefined : byId.get(message.replyTo);
        const reply =
          message.replyTo === undefined
            ? ''
            : answered
              ? replyHtml(answered, labels)
              : `<span class="reply">${escapeHtml(labels.replyMissing)}</span>`;
        // The user ID and time first, as in the text format: the name is the sender's own
        // choice, and could imitate what follows it.
        const name = shownName(message);
        const warning = message.shield
          ? note(labels.warning(message.shield.reasonKey))
          : '';
        const who = `<b class="id">${shownId(message.sender)}</b> ${iso === '?' ? '<time>?</time>' : `<time datetime="${iso}">${iso.slice(11, 16)}</time>`}${name ? ` <span class="name">(${isolated(name)})</span>` : ''}`;
        articles.push(
          `${heading}<article id="m${index}"><header>${who}</header>${reply}<div class="msg">${warning}${bodyHtml(message, labels)}</div></article>\n`,
        );
      }
      const exported = isoTime(exportedAt);
      subscriber.next(`<!doctype html>
<html lang="${escapeHtml(labels.lang)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(inline(room.name))}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${isolated(room.name)}</h1>
<p class="meta">${escapeHtml(labels.range)} · ${escapeHtml(labels.exported)} <time datetime="${exported}">${exported.replace('T', ' ').replace('Z', '')}</time> · ${escapeHtml(labels.timesUtc)}</p>
${articles.join('')}</body>
</html>
`);
      subscriber.complete();
    };
    write().catch((error: unknown) => subscriber.error(error));
  });
}
