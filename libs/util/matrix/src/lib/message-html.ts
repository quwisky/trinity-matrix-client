import DOMPurify from 'dompurify';
import { renderCodeBlocks } from './message-code-blocks';
import { linkifyText, trimTrailingUrlPunctuation } from './message-linkify';
import { spoilerReason } from './spoiler-text';
import {
  isMatrixLinkHref,
  isWellFormedUserId,
  matrixToPermalink,
  parseMatrixLink,
  parseMatrixToLink,
} from './matrix-to';

// Re-exported here, not from the barrel, so the linkify file's other helpers stay private.
export { escapeHtml, firstUrl, linkifyText } from './message-linkify';

// Tags/attributes permitted in Matrix `org.matrix.custom.html` message bodies
// (the spec allowlist). Anything outside this set is stripped.
const MATRIX_ALLOWED_TAGS = [
  'a',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'del',
  'div',
  'em',
  'font',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'details',
  'summary',
];
// `target` and `rel` stay out of the allowlist, so a sender's own values never survive;
// `markExternalLinks` sets them render-side on http(s) links only.
const MATRIX_ALLOWED_ATTR = [
  'href',
  'alt',
  'title',
  'width',
  'height',
  'src',
  'start',
  'color',
  'class',
  'data-mx-bg-color',
  'data-mx-color',
  'data-mx-emoticon',
  'data-mx-spoiler',
  'data-mx-maths',
];

/**
 * Attributes whose values are not URIs. DOMPurify tests every attribute it doesn't consider
 * URI-safe against ALLOWED_URI_REGEXP, which admits only Matrix's schemes, so without this
 * `color="#ff0000"`, `start="3"` and an image's `width`/`height` would be dropped.
 */
const MATRIX_URI_SAFE_ATTR = ['color', 'start', 'width', 'height'];

/**
 * The attributes Matrix permits on each tag ("Clients should only permit the attributes listed
 * for the tags below", spec v1.19 § m.room.message msgtypes). Keyed by upper-case `nodeName`;
 * a tag missing here keeps no attribute. `font` is deprecated (v1.10) and kept only so older
 * messages still read as their sender meant; `sanitizeOutgoingHtml` never sends it. `input` is
 * the render path's GFM checkbox, read by {@link normaliseTaskItems} and then removed. An
 * image's `width`/`height` reserve its box: {@link normaliseImages} keeps only plain 1–5 digit
 * values, and the feature layer draws an inline image no taller than 300px and no wider than the
 * body (`--trinity-message-image-max-height` on `img.mx-image` in
 * `apps/trinity/src/rendered-markdown.scss`), so a sender's size cannot open a huge empty box.
 */
const MATRIX_TAG_ATTRIBUTES: ReadonlyMap<string, ReadonlySet<string>> = new Map<
  string,
  ReadonlySet<string>
>([
  ['A', new Set(['href'])],
  [
    'IMG',
    new Set(['width', 'height', 'alt', 'title', 'src', 'data-mx-emoticon']),
  ],
  ['OL', new Set(['start'])],
  ['CODE', new Set(['class'])],
  [
    'SPAN',
    new Set([
      'data-mx-color',
      'data-mx-bg-color',
      'data-mx-spoiler',
      'data-mx-maths',
    ]),
  ],
  ['DIV', new Set(['data-mx-maths'])],
  ['FONT', new Set(['color', 'data-mx-color', 'data-mx-bg-color'])],
  ['INPUT', new Set(['type', 'checked'])],
]);

const NO_ATTRIBUTES: ReadonlySet<string> = new Set();

// The only image source Matrix permits ("src (provided it is a Matrix Content (mxc://) URI)",
// spec v1.19). Every other scheme is stripped below, so sender HTML can neither smuggle a
// tracking pixel nor embed a `data:` payload; such an image becomes its alt text.
const MXC_SCHEME = /^mxc:\/\//i;

// The only `class` tokens Matrix sanctions: `language-*`, on `code` (syntax highlighting). Every
// class the renderer needs (mx-spoiler, mx-emoticon, colour tokens, …) is added after this
// filter by a render-only pass, so a sender can borrow none of them, nor app/Ionic classes.
const ALLOWED_CLASS = /^language-[\w-]+$/;

let purifier: typeof DOMPurify | undefined;

/**
 * The default DOMPurify instance with the Matrix hooks on it. They register on the first call
 * rather than at import, so this library has no load-time side effect and the bundler can
 * leave its unused files out of the startup bundle.
 */
function matrixPurifier(): typeof DOMPurify {
  if (!purifier) {
    purifier = DOMPurify;
    // A sender's `<img src>` must BE an `mxc://` URI, not merely become one. DOMPurify trims
    // every attribute value before its attribute hooks see it, so the raw value is checked
    // here, first: ` mxc://…` or `\u0001mxc://…` loses its source instead of being trimmed into
    // a valid one.
    purifier.addHook('beforeSanitizeAttributes', (node) => {
      if (
        node.nodeName === 'IMG' &&
        !MXC_SCHEME.test(node.getAttribute('src') ?? '')
      ) {
        node.removeAttribute('src');
      }
    });

    // A sender's `formatted_body` can embed `<img src="https://attacker/x.gif">`, which the
    // browser would fetch on render, leaking the viewer's IP and acting as a read receipt. The
    // hook above strips the `src` of any non-`mxc:` image; this one enforces the per-tag
    // attribute list and filters `class` to the Matrix-sanctioned tokens.
    //
    // Shared by BOTH {@link sanitizeMatrixHtml} and {@link sanitizeOutgoingHtml}, so only
    // security belongs here: attributes set in `afterSanitizeAttributes` are not re-filtered
    // against ALLOWED_ATTR and would ride out onto the wire. It sits on the default DOMPurify
    // instance, so any other sanitizer in the app must create its own (`DOMPurify(window)`), as
    // the maths renderer does, or this per-tag table would strip its markup too.
    purifier.addHook('afterSanitizeAttributes', (node) => {
      const allowed = MATRIX_TAG_ATTRIBUTES.get(node.nodeName) ?? NO_ATTRIBUTES;
      for (const name of node.getAttributeNames()) {
        if (!allowed.has(name)) node.removeAttribute(name);
      }
      if (node.hasAttribute('class')) {
        const kept = (node.getAttribute('class') ?? '')
          .split(/\s+/)
          .filter((token) => ALLOWED_CLASS.test(token));
        if (kept.length > 0) {
          node.setAttribute('class', kept.join(' '));
        } else {
          node.removeAttribute('class');
        }
      }
    });
  }
  return purifier;
}

// Pure in its inputs (`html`, `addressedViewerId`); FIFO-bounded so a long session can't grow it.
const SANITIZED_HTML_CACHE_MAX = 1000;
const sanitizedHtmlCache = new Map<string, string>();

const MATRIX_PURIFY_CONFIG = {
  ALLOWED_TAGS: MATRIX_ALLOWED_TAGS,
  ALLOWED_ATTR: MATRIX_ALLOWED_ATTR,
  ADD_URI_SAFE_ATTR: MATRIX_URI_SAFE_ATTR,
  // Only safe URL schemes on href/src (DOMPurify also blocks javascript:).
  ALLOWED_URI_REGEXP: /^(?:https?|ftp|mailto|magnet|matrix|mxc):/i,
} as const;

/**
 * The render-side config: the Matrix allowlist plus `input` and the two attributes needed to
 * read a GFM checkbox other clients send. {@link normaliseTaskItems} replaces every input with
 * its glyph and sweeps both attributes off the tree before serialization. **Render only**:
 * `sanitizeOutgoingHtml` keeps {@link MATRIX_PURIFY_CONFIG}, so none of this widens what we send.
 */
const RENDER_PURIFY_CONFIG = {
  ...MATRIX_PURIFY_CONFIG,
  ADD_TAGS: ['input'],
  ADD_ATTR: ['type', 'checked'],
  // `type` needs this and `checked` does not: DOMPurify tests the value of any attribute it
  // doesn't consider URI-safe against ALLOWED_URI_REGEXP, so `type="checkbox"` would be dropped
  // while the valueless `checked` came through, leaving every incoming box unchecked. The
  // attribute is swept off the tree before serialization either way.
  ADD_URI_SAFE_ATTR: [...MATRIX_URI_SAFE_ATTR, 'type'],
  // No `as const`, unlike the config above: it would make these readonly tuples, which don't
  // satisfy DOMPurify's `string[]` config, so the overload stops matching and the `HTMLElement`
  // downcast at the call site fails to compile. Vitest does not typecheck; only `nx build` does.
};

/** "Tags must not be nested more than 100 levels deep" (spec v1.19). */
const MAX_NESTING_DEPTH = 100;

/**
 * Replace every element nested deeper than {@link MAX_NESTING_DEPTH} with its text. Iterative,
 * so hostile nesting cannot exhaust the stack, and linear: a flattened subtree is turned into
 * one text node and never visited again. Runs on both paths, before any render pass.
 */
function flattenDeepNesting(body: HTMLElement): void {
  const pending: Array<{ readonly element: Element; readonly depth: number }> =
    [{ element: body, depth: 0 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const depth = next.depth + 1;
    for (const child of [...next.element.children]) {
      if (depth > MAX_NESTING_DEPTH) {
        child.replaceWith(
          child.ownerDocument.createTextNode(child.textContent ?? ''),
        );
      } else {
        pending.push({ element: child, depth });
      }
    }
  }
}

/**
 * `font` and `strike` are read for older messages but never sent (deprecated in spec v1.10):
 * `font` gives way to its content and `strike` becomes `del`, which is what the markdown
 * renderer emits for `~~text~~`.
 */
function replaceDeprecatedTags(root: ParentNode): void {
  // The type argument selects the generic overload; lib.dom marks the `font`/`strike`
  // tag-name overloads deprecated, which `@typescript-eslint/no-deprecated` rejects.
  for (const font of root.querySelectorAll<HTMLElement>('font')) {
    font.replaceWith(...font.childNodes);
  }
  for (const strike of root.querySelectorAll<HTMLElement>('strike')) {
    const del = strike.ownerDocument.createElement('del');
    del.append(...strike.childNodes);
    strike.replaceWith(del);
  }
}

/**
 * Sanitize sender-provided HTML (`formatted_body`) for RENDERING, against the Matrix allowlist.
 * Federated, end-to-end-encrypted content is untrusted and can't be scanned server-side, so it
 * is scrubbed here explicitly rather than relying on Angular's implicit `[innerHTML]`
 * sanitization at the render leaf. Never wrap the result in `bypassSecurityTrust*`.
 *
 * Also applies render-only normalisation (spoilers, syntax highlighting), which is why
 * {@link sanitizeOutgoingHtml} exists separately for the send path. Memoized by input (see
 * {@link sanitizedHtmlCache}).
 */
export function sanitizeMatrixHtml(
  html: string,
  /** The viewer's ID, only when the event's `m.mentions` names them; see {@link markMentionPills}. */
  addressedViewerId: string | null = null,
  /** Display names by user ID for mention pills, from {@link mentionNamesIn}. */
  mentionNames: Readonly<Record<string, string>> = {},
): string {
  // Whether the event addresses the viewer, and the names its pills show, are part of the
  // OUTPUT, so they are part of the key: otherwise one event's rendering leaks to another with
  // the same body, and survives an account switch or a rename.
  const cacheKey = `${addressedViewerId ?? ''}\u0000${JSON.stringify(mentionNames)}\u0000${html}`;
  const memoized = sanitizedHtmlCache.get(cacheKey);
  if (memoized !== undefined) {
    return memoized;
  }
  const clean = sanitizeMatrixHtmlUncached(
    html,
    addressedViewerId,
    mentionNames,
  );
  if (sanitizedHtmlCache.size >= SANITIZED_HTML_CACHE_MAX) {
    const oldest = sanitizedHtmlCache.keys().next().value;
    if (oldest !== undefined) {
      sanitizedHtmlCache.delete(oldest);
    }
  }
  sanitizedHtmlCache.set(cacheKey, clean);
  return clean;
}

/**
 * {@link sanitizeMatrixHtml} without its memo, for a caller that renders many messages once,
 * as an export does: it would push out what the open timeline keeps there.
 */
export function sanitizeMatrixHtmlUncached(
  html: string,
  addressedViewerId: string | null = null,
  mentionNames: Readonly<Record<string, string>> = {},
): string {
  // RETURN_DOM hands back the scrubbed <body>, so the passes below run on the tree DOMPurify
  // built: one parse, one serialize.
  // `as const` keeps DOMPurify's typed overload (spread into a plain object it widens to
  // `boolean` and the return falls back to `string`), so dropping RETURN_DOM later is a compile
  // error rather than `innerHTML` being undefined and every body rendering as "undefined".
  const body = matrixPurifier().sanitize(html, {
    ...RENDER_PURIFY_CONFIG,
    RETURN_DOM: true as const,
  }) as HTMLElement;
  flattenDeepNesting(body);
  normaliseMatrixUris(body);
  markExternalLinks(body);
  normaliseSpoilers(body);
  normaliseColours(body);
  normaliseMaths(body);
  normaliseImages(body);
  normaliseTaskItems(body);
  markWideLists(body);
  renderCodeBlocks(body);
  markMentionPills(body, addressedViewerId, mentionNames);
  return body.innerHTML;
}

/**
 * Angular sanitizes `[innerHTML]` after this sanitizer and does not trust custom URI schemes, so
 * convert valid `matrix:` links to their HTTPS matrix.to form first. Malformed Matrix URIs
 * become a deliberately invalid permalink that the click directive intercepts to explain the
 * error, rather than leaving a dead or externally navigable link.
 */
function normaliseMatrixUris(body: HTMLElement): void {
  for (const anchor of body.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') ?? '';
    if (!/^matrix:/i.test(href)) continue;
    const target = parseMatrixLink(href);
    anchor.setAttribute(
      'href',
      target
        ? matrixToPermalink(target)
        : 'https://matrix.to/#/__invalid-matrix-uri__',
    );
  }
}

/** A link that leaves Trinity: only `http(s)`. `mailto:`, `ftp:` and `magnet:` keep their behaviour. */
const EXTERNAL_LINK = /^https?:/i;

/** The spec asks for `noopener`; `noreferrer` also keeps the room's URL out of the destination's logs. */
const EXTERNAL_LINK_REL = 'noopener noreferrer';

/**
 * What the URL parser drops from an href (URL Standard): leading C0 controls and spaces, and
 * ASCII tab, LF and CR anywhere. DOMPurify keeps them, so `\u0001https://…` and
 * `ht\ttps://…` still open `https://…`. Neither pattern can backtrack: the first is anchored
 * and non-global, the second matches one character at a time. Trailing controls don't change
 * the scheme, so they need no pass.
 */
const URL_LEADING_CONTROLS = /^[\u0000- ]+/;
const URL_TAB_OR_NEWLINE = /[\t\n\r]/g;

/**
 * Give every link that leaves Trinity `target="_blank"` and `rel="noopener noreferrer"`, so
 * middle-click, modifier-click, context-menu and drag behave like the plain click
 * `MatrixLinkDirective` intercepts. {@link showAddress} gives it, and a `mailto:`, `ftp:` or
 * `magnet:` link, its tooltip.
 * Runs after {@link normaliseMatrixUris}, so `matrix:` links are already permalinks and stay
 * routed in Trinity.
 *
 * Render-only: `target` is in neither allowlist, so a sender's own `target` never survives and
 * attributes set here never reach the wire.
 */
function markExternalLinks(root: ParentNode): void {
  for (const anchor of root.querySelectorAll('a[href]')) {
    const href = (anchor.getAttribute('href') ?? '')
      .replace(URL_LEADING_CONTROLS, '')
      .replace(URL_TAB_OR_NEWLINE, '');
    if (!EXTERNAL_LINK.test(href)) {
      try {
        showAddress(anchor, href);
      } catch {
        // Not an address, so there is none to show.
      }
      continue;
    }
    // Write back the URL the browser would open, so `https:\\host` or `http:host` reads as the
    // external address it is, and Angular's URL check sees it too: a permalink left with a leading
    // control character is marked `unsafe:` and MatrixLinkDirective can't route it.
    let resolved: string;
    try {
      resolved = new URL(href, document.baseURI).href;
    } catch {
      anchor.removeAttribute('href');
      continue;
    }
    anchor.setAttribute('href', resolved);
    if (isMatrixLinkHref(resolved)) continue;
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', EXTERNAL_LINK_REL);
    showAddress(anchor, resolved);
  }
}

/**
 * Make a link's address its tooltip, unless its text already is: the desktop app has no status
 * bar to show where a link leads. Like a browser's, this leaves out a name before the host,
 * which can pass for the host.
 */
function showAddress(anchor: Element, href: string): void {
  // The innermost tooltip shows, so one inside the link would cover this one.
  for (const inner of anchor.querySelectorAll('[title]')) {
    inner.removeAttribute('title');
  }
  const address = new URL(href);
  address.username = '';
  address.password = '';
  // Text in an element can be hidden, as a spoiler's is.
  if (!anchor.childElementCount && anchor.textContent === address.href) {
    anchor.removeAttribute('title');
  } else {
    anchor.setAttribute('title', address.href);
  }
}

/**
 * {@link linkifyText}, with each link that leaves Trinity marked as {@link markExternalLinks}
 * marks it, without a tooltip: its text is its address. `linkifyText` emits exactly
 * `<a href="…">` with an escaped URL, so the fixed pattern matches only its own output. Use it
 * for any plain text shown as a message (body, room topic, composer preview) so its links open
 * alike.
 */
export function linkifyMessageText(text: string): string | null {
  return (
    linkifyText(text)?.replace(/<a href="([^"]*)">/g, (anchor, href: string) =>
      EXTERNAL_LINK.test(href) && !isMatrixLinkHref(href)
        ? `<a href="${href}" target="_blank" rel="${EXTERNAL_LINK_REL}">`
        : anchor,
    ) ?? null
  );
}

/**
 * The addresses of the links in rendered message HTML that leave Trinity, each once, in the
 * order shown: those {@link markExternalLinks} marked, so never a Matrix link or a mention.
 * Not one behind a spoiler, which a list of them would give away.
 */
export function externalLinks(html: string): string[] {
  const doc = new DOMParser().parseFromString(
    `<!doctype html><body>${html}`,
    'text/html',
  );
  return [
    ...new Set(
      [...doc.querySelectorAll('a[target="_blank"][href]')]
        .filter((anchor) => !anchor.closest('.mx-spoiler'))
        .map((anchor) => anchor.getAttribute('href') ?? ''),
    ),
  ];
}

/** Images one message may show inline; past it the rest read as their alt text. */
const MAX_INLINE_IMAGES = 10;

/** A plain `mxc://server/media-id`, the shape the SDK accepts (as InlineMxcImagesDirective). */
const MXC_IMAGE_SOURCE = /^mxc:\/\/[^/\s]+\/[\w-]+$/;

/** A sender `width`/`height` the leaf may trust to reserve a box: 1–5 digits, nothing else. */
const SENDER_SIZE = /^\d{1,5}$/;

/**
 * Prepare every image for the render leaf. A valid `mxc://` source moves to `data-mx-src`:
 * Angular strips `data-*` at the leaf, so the browser never sees an `mxc:` URL (the CSP would
 * block it), and InlineMxcImagesDirective re-reads it and resolves it through authenticated
 * media. Any other image (no source, `data:`, `blob:`, remote), and every image over the cap,
 * becomes its alt text here, never a fetch; without one, an {@link unnamedImage} marker.
 *
 * MSC2545 custom emoji (`data-mx-emoticon`) are capped at the leaf (50). Other images are marked
 * `mx-image`, the first {@link MAX_INLINE_IMAGES} only, so a crafted message cannot fire many
 * downloads; outside a link they are buttons that open the viewer. The leaf names an image in
 * the user's language: its `alt` when the sender gave none, and the button's label.
 * Their `width`/`height` survive only as plain digits; the leaf caps the drawn size (300px tall).
 */
function normaliseImages(root: ParentNode): void {
  let inline = 0;
  for (const image of root.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? '';
    const alt = image.getAttribute('alt');
    const emote = image.hasAttribute('data-mx-emoticon');
    if (
      !MXC_IMAGE_SOURCE.test(source) ||
      (!emote && inline >= MAX_INLINE_IMAGES)
    ) {
      const name = emote ? alt : alt?.trim() || null;
      image.replaceWith(name ?? unnamedImage(image, emote));
      continue;
    }
    image.removeAttribute('src');
    image.setAttribute('data-mx-src', source);
    if (emote) {
      image.classList.add('mx-emoticon');
      image.removeAttribute('width');
      image.setAttribute('height', '32');
      continue;
    }
    inline += 1;
    for (const size of ['width', 'height']) {
      if (!SENDER_SIZE.test(image.getAttribute(size) ?? '')) {
        image.removeAttribute(size);
      }
    }
    const name = alt?.trim();
    image.classList.add('mx-image');
    if (name) {
      image.setAttribute('alt', name);
    } else {
      image.removeAttribute('alt');
    }
    if (!image.closest('a[href]')) {
      image.setAttribute('role', 'button');
      image.setAttribute('tabindex', '0');
    }
  }
}

/**
 * What stands for an image the message may not show and its sender did not name: an empty
 * span InlineMxcImagesDirective turns into "Image" or "custom emoji" in the user's language.
 * Until then it adds nothing to `textContent`, as a shown image adds nothing. A sender cannot
 * write the class ({@link ALLOWED_CLASS}). Inside `code` it is nothing at all: an element there
 * would stop the block being numbered and highlighted.
 */
function unnamedImage(image: Element, emote: boolean): HTMLElement | string {
  if (image.closest('code')) return '';
  const marker = image.ownerDocument.createElement('span');
  marker.className = emote ? 'mx-unnamed-emoji' : 'mx-unnamed-image';
  return marker;
}

/**
 * Mark maths for the render leaf (Matrix spec v1.11 "Mathematical messages"):
 * `span[data-mx-maths]` is inline, `div[data-mx-maths]` display. The sender's fallback content
 * stays until MathsDirective has KaTeX render the LaTeX it re-reads from this string (Angular
 * strips `data-*` at the leaf). Empty maths keeps its fallback.
 *
 * An image in a marked fallback becomes its alt text: KaTeX replaces the fallback, so the inline
 * images {@link normaliseImages} counts and the leaf pairs in document order would fall out of
 * step. Runs before it.
 */
function normaliseMaths(root: ParentNode): void {
  for (const node of root.querySelectorAll(
    'span[data-mx-maths], div[data-mx-maths]',
  )) {
    if ((node.getAttribute('data-mx-maths') ?? '').trim()) {
      node.classList.add('mx-maths');
      for (const image of node.querySelectorAll('img')) {
        image.replaceWith(
          image.getAttribute('alt')?.trim() || unnamedImage(image, false),
        );
      }
    }
  }
}

/** The users a `formatted_body` links to, which {@link sanitizeMatrixHtml} renders as pills. */
export function linkedUserIds(html: string | null): string[] {
  if (!html || !/matrix/i.test(html)) {
    return [];
  }
  // A DOMParser document is inert: it runs no scripts and loads no images.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const ids = new Set<string>();
  for (const anchor of doc.querySelectorAll('a[href]')) {
    const target = parseMatrixLink(anchor.getAttribute('href') ?? '');
    if (target?.kind === 'user' && isWellFormedUserId(target.userId)) {
      ids.add(target.userId);
    }
  }
  return [...ids];
}

/**
 * The known display names of the users `html` links to, for {@link sanitizeMatrixHtml}.
 * `nameOf` should return nothing for a user without a name, so their pill shows the Matrix ID.
 */
export function mentionNamesIn(
  html: string | null,
  nameOf: (userId: string) => string | null | undefined,
): Readonly<Record<string, string>> {
  const names: Record<string, string> = {};
  for (const userId of linkedUserIds(html)) {
    const name = nameOf(userId);
    if (name && name !== userId) {
      names[userId] = name;
    }
  }
  return names;
}

/**
 * Tag `matrix.to` user links as mentions, and mark them as addressed to the viewer when the
 * event says so.
 *
 * The pill's text is the linked user's name from `names` (else their Matrix ID), never the
 * sender's link text, which could name one person while linking to another. The title carries
 * the Matrix ID either way.
 *
 * `.mention` is keyed off the href, so mentions written in other clients render like ours.
 * `.mention--self` is NOT: `formatted_body` is sender-written, so anyone could put
 * `<a href="…/@you">` in a message and get the "addressed to you" treatment without addressing
 * you. It is gated on the event's `m.mentions`, so the strong visual means what a notification
 * means, and it goes on the viewer's own pill only: the same message can mention others.
 *
 * Render-only, not in the `afterSanitizeAttributes` hook: attributes set there are not
 * re-filtered and would ride out onto the wire. Running after DOMPurify also means any `class`
 * the sender wrote is already gone ({@link ALLOWED_CLASS}).
 */
function markMentionPills(
  body: HTMLElement,
  addressedViewerId: string | null,
  names: Readonly<Record<string, string>>,
): void {
  for (const anchor of body.querySelectorAll('a[href]')) {
    const target = parseMatrixToLink(anchor.getAttribute('href') ?? '');
    if (target?.kind !== 'user' || !isWellFormedUserId(target.userId)) {
      continue;
    }
    const name = names[target.userId];
    anchor.textContent = name ? `@${name}` : target.userId;
    anchor.setAttribute('title', target.userId);
    anchor.classList.add('mention');
    if (target.userId === addressedViewerId) {
      anchor.classList.add('mention--self');
    }
  }
}

/**
 * Sanitize HTML we are about to SEND against the same Matrix allowlist the incoming path uses,
 * so the client never emits a `formatted_body` its own renderer would strip.
 *
 * Applies none of {@link sanitizeMatrixHtml}'s render-only normalisation (spoiler attributes,
 * highlight spans): that is presentation other clients neither expect nor keep. Not memoized:
 * every composed message is distinct, so caching would only evict useful timeline entries.
 */
export function sanitizeOutgoingHtml(html: string): string {
  const body = matrixPurifier().sanitize(html, {
    ...MATRIX_PURIFY_CONFIG,
    RETURN_DOM: true as const,
  }) as HTMLElement;
  flattenDeepNesting(body);
  replaceDeprecatedTags(body);
  enforceMxcImages(body);
  return body.innerHTML;
}

/**
 * Reduce every `<img>` we would send whose source is not `mxc:` to its alt text.
 *
 * Matrix accepts no other source, so anything else is an empty box on arrival. The markdown
 * renderer (`image()` in message-content.ts) only sees markdown image tokens and marked passes
 * raw HTML through, so a typed `<img src="data:…">` would ship its whole payload and
 * `<img src="https://…">` a src-less box. This is the one path everything outgoing shares.
 */
function enforceMxcImages(root: ParentNode): void {
  for (const img of root.querySelectorAll('img')) {
    if (!/^mxc:/i.test(img.getAttribute('src') ?? '')) {
      img.replaceWith(img.getAttribute('alt') ?? '');
    }
  }
}

/**
 * Tag spoilers for the renderer. `data-mx-spoiler` marks one in Matrix HTML, but Angular's
 * `[innerHTML]` sanitizer (the re-scrub at the render leaf) drops all `data-*`, so mirror it onto
 * the sanctioned `mx-spoiler` class (class/tabindex/role survive that pass). Focusable with
 * role=button so keyboard users can reveal it too.
 *
 * Render-side only, not in the DOMPurify hook: the hook also runs on the send path, and
 * attributes it sets are not re-filtered against ALLOWED_ATTR, so `tabindex`/`role` (in neither
 * allowlist) would end up in outgoing `formatted_body`.
 *
 * The reason is copied into `label`, which Angular keeps and which is inert on `span`. The
 * concealed bar shows it as generated content (rendered-markdown.scss), keeping it out of
 * `textContent`, copies and the edit-history diff. SpoilerRevealDirective words that bar and
 * names the concealed spoiler for screen readers in the user's language (`data-spoiler-bar`
 * and `aria-label`, from `label`) instead of its hidden text; it removes both and the role on
 * reveal, and the tab stop once the revealed spoiler does not hold focus.
 */
function normaliseSpoilers(root: ParentNode): void {
  for (const node of root.querySelectorAll('[data-mx-spoiler]')) {
    node.classList.add('mx-spoiler');
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    const reason = spoilerReason(node.getAttribute('data-mx-spoiler') ?? '');
    if (reason) node.setAttribute('label', reason);
  }
}

/** `#` and exactly six hex digits: the only sender colour Trinity applies. */
const SENDER_COLOUR = /^#([0-9a-f]{6})$/i;

/**
 * Turn sender colours into class tokens the render leaf can read: `mx-fg-rrggbb` from
 * `data-mx-color` (or a `font`'s deprecated `color`), `mx-bg-rrggbb` from `data-mx-bg-color`.
 * Angular's `[innerHTML]` sanitizer strips `data-*` and `style` but keeps `class`, and the colour
 * is applied only after the leaf checks its contrast against the current theme
 * (`SenderColoursDirective`), which this memoized, theme-free string cannot know. `color` is
 * removed so no browser paints an unchecked colour.
 *
 * Render-only and after DOMPurify: the hook removed every sender `class` outside `code`
 * ({@link ALLOWED_CLASS}), so a sender cannot write a token directly.
 */
function normaliseColours(root: ParentNode): void {
  for (const node of root.querySelectorAll(
    'span[data-mx-color], span[data-mx-bg-color], font[data-mx-color], font[data-mx-bg-color], font[color]',
  )) {
    // The first valid colour wins, so an invalid `data-mx-color` can't hide a valid `font color`.
    const fg =
      SENDER_COLOUR.exec(node.getAttribute('data-mx-color') ?? '')?.[1] ??
      (node.nodeName === 'FONT'
        ? SENDER_COLOUR.exec(node.getAttribute('color') ?? '')?.[1]
        : undefined);
    const bg = SENDER_COLOUR.exec(
      node.getAttribute('data-mx-bg-color') ?? '',
    )?.[1];
    if (fg) node.classList.add(`mx-fg-${fg.toLowerCase()}`);
    if (bg) node.classList.add(`mx-bg-${bg.toLowerCase()}`);
    node.removeAttribute('color');
  }
}

/** The ballot glyphs a task item opens with, as written by the markdown checkbox renderer. */
const TASK_GLYPH = /^[☑☐]\s/;

/**
 * A GFM checkbox as text, done or not. The single definition of a task item's look: the markdown
 * renderer writes it, {@link normaliseTaskItems} writes it for checkboxes from other clients,
 * and {@link TASK_GLYPH} matches it. The trailing space separates it from the item's text and
 * is what that pattern keys on.
 */
export function taskGlyph(checked: boolean): string {
  return checked ? '☑ ' : '☐ ';
}

/**
 * Turn every GFM checkbox into its glyph, and mark the items that carry one.
 *
 * Our own sends already carry ☑/☐ as text (`checkbox` in message-content.ts); other clients send
 * an `<input>`, which the allowlist drops, so this converts it and both render alike.
 *
 * That is why {@link RENDER_PURIFY_CONFIG} lets `input` (and the two attributes needed to read
 * it) past DOMPurify: every input is replaced or deleted and both attributes are swept off the
 * whole tree before serialization, so neither can reach the output (pinned by tests).
 * `sanitizeOutgoingHtml` keeps the untouched allowlist and still drops the tag.
 *
 * `mx-task` is keyed on the glyph OPENING the item: anywhere else it is a typed character and
 * the item keeps its bullet. Render-side only, like {@link normaliseSpoilers}: in outgoing
 * `formatted_body` it would be markup no other client asked for.
 */
function normaliseTaskItems(root: ParentNode): void {
  for (const box of root.querySelectorAll('input')) {
    const isCheckbox = box.getAttribute('type')?.toLowerCase() === 'checkbox';
    box.replaceWith(
      isCheckbox
        ? box.ownerDocument.createTextNode(
            taskGlyph(box.hasAttribute('checked')),
          )
        : // Anything else was never renderable here; drop it rather than leave a control.
          '',
    );
  }
  // `type`/`checked` are in neither Matrix allowlist. ADD_ATTR is per-call, not per-tag, so
  // they could otherwise ride out on an unrelated element that happened to carry one.
  for (const node of root.querySelectorAll('[type], [checked]')) {
    node.removeAttribute('type');
    node.removeAttribute('checked');
  }
  for (const item of root.querySelectorAll('li')) {
    if (TASK_GLYPH.test(item.textContent ?? '')) {
      item.classList.add('mx-task');
    }
  }
}

/**
 * Mark ordered lists whose numbers are too long for the list's usual indent: `mx-ol-wide` when
 * the longest number has two characters (`10`, `-9`), `mx-ol-long` past that (`100`, or a
 * sender's `start="100000"`), whose numbers the stylesheet puts inside the items. Otherwise they
 * would hang out of the message body, which clips anything beside it. Render-only.
 */
function markWideLists(root: ParentNode): void {
  for (const list of root.querySelectorAll('ol')) {
    const parsed = Number.parseInt(list.getAttribute('start') ?? '', 10);
    const first = Number.isFinite(parsed) ? parsed : 1;
    const items = list.querySelectorAll(':scope > li').length;
    const last = first + Math.max(items - 1, 0);
    const widest = Math.max(String(first).length, String(last).length);
    if (widest > 2) {
      list.classList.add('mx-ol-long');
    } else if (widest === 2) {
      list.classList.add('mx-ol-wide');
    }
  }
}

/**
 * Sanitized message HTML with each bare http(s) URL in its text made a link, marked like
 * {@link linkifyMessageText}. Text already inside a link, inline code or a code block is left
 * alone. Senders often deliver URLs as plain text inside HTML: a plain-text rich reply carries a
 * formatted_body only for its `<mx-reply>` quote. Links are built with createElement from the
 * matched URL, so no text can become markup.
 */
export function linkifyHtml(html: string): string {
  if (!/https?:\/\//.test(html)) {
    return html;
  }
  const doc = new DOMParser().parseFromString(
    `<!doctype html><body>${html}`,
    'text/html',
  );
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest('a, code, pre')) texts.push(node as Text);
  }
  let linked = false;
  for (const text of texts) {
    const re = /https?:\/\/[^\s<>"']+/g;
    const parts: Node[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text.data)) !== null) {
      const url = trimTrailingUrlPunctuation(match[0]);
      parts.push(doc.createTextNode(text.data.slice(lastIndex, match.index)));
      const anchor = doc.createElement('a');
      anchor.setAttribute('href', url);
      anchor.textContent = url;
      parts.push(anchor);
      lastIndex = match.index + url.length;
    }
    if (parts.length === 0) continue;
    parts.push(doc.createTextNode(text.data.slice(lastIndex)));
    text.replaceWith(...parts);
    linked = true;
  }
  if (!linked) {
    return html;
  }
  markExternalLinks(doc.body);
  return doc.body.innerHTML;
}
