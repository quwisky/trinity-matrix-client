import { describe, expect, it, vi } from 'vitest';
import {
  linkedUserIds,
  mentionNamesIn,
  sanitizeMatrixHtml,
  sanitizeOutgoingHtml,
} from './message-html';
import { firstUrl, linkifyText } from './message-linkify';

describe('firstUrl', () => {
  it('returns the first http(s) URL', () => {
    expect(firstUrl('see https://example.com/x and http://b.test')).toBe(
      'https://example.com/x',
    );
  });

  it('trims trailing sentence punctuation', () => {
    expect(firstUrl('go to https://example.com.')).toBe('https://example.com');
    expect(firstUrl('(https://example.com)')).toBe('https://example.com');
  });

  it('returns null when there is no URL', () => {
    expect(firstUrl('no links here')).toBeNull();
  });
});

// A long run of trailing-set characters that is not at the end of the URL used to make
// the anchored trim retry the run from every start position: quadratic in the run length.
// The run stays inside the 64 KB event limit, and the bound is generous for a slow runner.
const LONG_RUN = 60_000;
const TRIM_BUDGET_MS = 50;

describe('trailing URL punctuation', () => {
  const cases: readonly {
    name: string;
    text: string;
    url: string;
    rest: string;
  }[] = [
    {
      name: 'none',
      text: 'https://example.com/a',
      url: 'https://example.com/a',
      rest: '',
    },
    {
      name: 'one',
      text: 'https://example.com/a,',
      url: 'https://example.com/a',
      rest: ',',
    },
    {
      name: 'many',
      text: 'https://example.com/a...',
      url: 'https://example.com/a',
      rest: '...',
    },
    {
      name: 'a mix',
      text: 'https://example.com/a.b?c=d!).;:,]}?',
      url: 'https://example.com/a.b?c=d',
      rest: '!).;:,]}?',
    },
    {
      name: 'the outer ) of a URL ending in ) inside parentheses',
      text: '(https://en.wikipedia.org/wiki/Foo_(bar))',
      url: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      rest: ')',
    },
    {
      name: 'nothing of a URL whose own brackets end it',
      text: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      url: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      rest: '',
    },
    {
      name: 'the full stop after a URL whose own brackets end it',
      text: 'https://example.com/a[1]{2}.',
      url: 'https://example.com/a[1]{2}',
      rest: '.',
    },
  ];

  for (const { name, text, url, rest } of cases) {
    it(`firstUrl trims ${name}`, () => {
      expect(firstUrl(text)).toBe(url);
    });

    it(`linkifyText leaves ${name} outside the link`, () => {
      const lead = text.slice(0, text.indexOf('http'));
      expect(linkifyText(text)).toBe(
        `${lead}<a href="${url}">${url}</a>${rest}`,
      );
    });
  }

  it('trims in linear time when a long punctuation run is followed by more URL', () => {
    const text = `https://example.com/${'.'.repeat(LONG_RUN)}x`;

    const start = performance.now();
    const first = firstUrl(text);
    const html = linkifyText(text);
    const elapsed = performance.now() - start;

    expect(first).toBe(text);
    expect(html).toBe(`<a href="${text}">${text}</a>`);
    expect(elapsed).toBeLessThan(TRIM_BUDGET_MS);
  });

  it('still trims a long trailing punctuation run', () => {
    const run = ')'.repeat(LONG_RUN);
    expect(firstUrl(`https://example.com/a${run}`)).toBe(
      'https://example.com/a',
    );
  });
});

/** Parse sanitized HTML back into a document fragment for attribute assertions. */
function parse(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

describe('sanitizeMatrixHtml — embedded documents', () => {
  it('removes iframe markup and its destination', () => {
    const clean = sanitizeMatrixHtml(
      '<iframe src="https://attacker.example"></iframe><p>safe</p>',
    );

    expect(clean).toBe('<p>safe</p>');
    expect(clean).not.toContain('attacker.example');
  });
});

describe('sanitizeMatrixHtml — Matrix URI links', () => {
  it('rewrites a valid matrix: URI to HTTPS before Angular sanitizes the render leaf', () => {
    const clean = sanitizeMatrixHtml(
      '<a href="matrix:roomid/room:remote?via=remote.example">Remote room</a>',
    );

    expect(parse(clean).querySelector('a')?.getAttribute('href')).toBe(
      'https://matrix.to/#/!room%3Aremote?via=remote.example',
    );
  });

  it('keeps a malformed matrix: URI interceptable without preserving its unsafe scheme', () => {
    const clean = sanitizeMatrixHtml(
      '<a href="matrix:unknown/something">Broken room link</a>',
    );

    expect(parse(clean).querySelector('a')?.getAttribute('href')).toBe(
      'https://matrix.to/#/__invalid-matrix-uri__',
    );
    expect(clean).not.toContain('href="matrix:');
  });
});

describe('linkifyText', () => {
  it('wraps a bare URL in an anchor, keeping the surrounding text', () => {
    expect(linkifyText('check https://example.com now')).toBe(
      'check <a href="https://example.com">https://example.com</a> now',
    );
  });

  it('returns null when there is no URL (keeps plain-text rendering)', () => {
    expect(linkifyText('just some text')).toBeNull();
  });

  it('leaves trailing sentence punctuation outside the link', () => {
    expect(linkifyText('see https://example.com.')).toBe(
      'see <a href="https://example.com">https://example.com</a>.',
    );
  });

  it('linkifies multiple URLs', () => {
    const html = linkifyText('https://a.com and https://b.com');
    expect(html).toContain('<a href="https://a.com">https://a.com</a>');
    expect(html).toContain('<a href="https://b.com">https://b.com</a>');
  });

  it('HTML-escapes the surrounding text and the URL', () => {
    // The `<script>` is escaped (not executable), and `&` in the query is escaped.
    const html = linkifyText('<script> https://x.com/?a=1&b=2');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('href="https://x.com/?a=1&amp;b=2"');
  });

  it('renders newlines as <br>', () => {
    expect(linkifyText('a\nhttps://x.com')).toBe(
      'a<br><a href="https://x.com">https://x.com</a>',
    );
  });
});

describe('sanitizeMatrixHtml — task items', () => {
  it('marks a task item so the renderer can drop its bullet', () => {
    // The checkbox is already a ☑/☐ glyph in the item's text, so a list marker beside it
    // reads as "• ☑ done". The class is what the stylesheet keys off, and it survives
    // Angular's [innerHTML] sanitizer.
    const clean = sanitizeMatrixHtml('<ul><li>☑ done</li><li>☐ todo</li></ul>');
    const items = parse(clean).querySelectorAll('li');

    expect(items[0].classList.contains('mx-task')).toBe(true);
    expect(items[1].classList.contains('mx-task')).toBe(true);
  });

  it('renders an incoming checkbox as the glyph our own task lists use', () => {
    // What Element and every other GFM client puts on the wire. `input` is in neither
    // allowlist, so this used to arrive as bare text with the done state simply gone.
    const clean = sanitizeMatrixHtml(
      '<ul><li><input type="checkbox" checked disabled> done</li>' +
        '<li><input type="checkbox" disabled> todo</li></ul>',
    );
    const items = parse(clean).querySelectorAll('li');

    expect(clean).not.toContain('<input');
    expect(items[0].textContent?.trimStart().startsWith('☑')).toBe(true);
    expect(items[1].textContent?.trimStart().startsWith('☐')).toBe(true);
    expect(items[0].classList.contains('mx-task')).toBe(true);
    expect(items[1].classList.contains('mx-task')).toBe(true);
  });

  it('drops a non-checkbox input, and leaks neither it nor its attributes', () => {
    // `input` is only let past DOMPurify so the checkbox above can be read; nothing of it
    // may survive the pass, and the attributes it needed must not ride out on anything else.
    const clean = sanitizeMatrixHtml(
      '<p><input type="text" value="pwned"></p><span type="text">hi</span>',
    );

    expect(clean).not.toContain('<input');
    expect(clean).not.toContain('type=');
    expect(clean).not.toContain('pwned');
  });

  it('leaves an incoming checkbox out of what we send', () => {
    // The send path keeps the untouched allowlist, so the tag is simply dropped there.
    const outgoing = sanitizeOutgoingHtml(
      '<ul><li><input type="checkbox" checked> done</li></ul>',
    );

    expect(outgoing).not.toContain('<input');
    expect(outgoing).not.toContain('☑');
  });

  it('leaves an ordinary list item alone', () => {
    // The glyph has to OPEN the item. Anywhere else it is just a character someone typed,
    // and the item is a normal one that should keep its bullet.
    const clean = sanitizeMatrixHtml(
      '<ul><li>milk</li><li>ticked it ☑</li></ul>',
    );
    const items = parse(clean).querySelectorAll('li');

    expect(items[0].classList.contains('mx-task')).toBe(false);
    expect(items[1].classList.contains('mx-task')).toBe(false);
  });
});

describe('sanitizeMatrixHtml — spoilers', () => {
  it('tags a spoiler with the mx-spoiler class and makes it keyboard-activatable', () => {
    const clean = sanitizeMatrixHtml(
      'peek: <span data-mx-spoiler>the butler did it</span>',
    );
    // The mx-spoiler *class* is what the renderer keys off — it survives Angular's
    // [innerHTML] sanitizer, unlike the data-mx-spoiler attribute.
    const spoiler = parse(clean).querySelector('.mx-spoiler');

    expect(spoiler).not.toBeNull();
    expect(spoiler?.textContent).toBe('the butler did it');
    expect(spoiler?.getAttribute('tabindex')).toBe('0');
    expect(spoiler?.getAttribute('role')).toBe('button');
  });

  it('keeps a spoiler reason on the attribute', () => {
    const clean = sanitizeMatrixHtml(
      '<span data-mx-spoiler="ending">she lives</span>',
    );
    const spoiler = parse(clean).querySelector('[data-mx-spoiler]');
    expect(spoiler?.getAttribute('data-mx-spoiler')).toBe('ending');
  });

  it('does not make ordinary spans focusable', () => {
    const clean = sanitizeMatrixHtml('<span>just text</span>');
    const span = parse(clean).querySelector('span');
    expect(span?.hasAttribute('tabindex')).toBe(false);
    expect(span?.hasAttribute('role')).toBe(false);
  });

  it('still strips dangerous markup around a spoiler', () => {
    const clean = sanitizeMatrixHtml(
      '<span data-mx-spoiler onclick="steal()">x</span><script>bad()</script>',
    );
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('<script');
  });
});

describe('sanitizeMatrixHtml — MSC2545 custom emotes', () => {
  it('marks a valid mxc custom emote for authenticated-media resolution', () => {
    const clean = sanitizeMatrixHtml(
      '<img data-mx-emoticon src="mxc://hs/wave" alt=":wave:" title="wave" height="99" width="99">',
    );
    const image = parse(clean).querySelector('img.mx-emoticon');

    // The source moves to data-mx-src, which Angular strips at the leaf: the browser never
    // sees an mxc: URL, and InlineMxcImagesDirective re-reads it from this string.
    expect(image?.hasAttribute('src')).toBe(false);
    expect(image?.getAttribute('data-mx-src')).toBe('mxc://hs/wave');
    expect(image?.getAttribute('data-mx-emoticon')).toBe('');
    expect(image?.getAttribute('height')).toBe('32');
    expect(image?.hasAttribute('width')).toBe(false);
  });

  it.each([
    'https://tracker.test/pixel',
    'data:image/png;base64,eA==',
    'blob:evil',
  ])('turns a custom emote from %s into its readable fallback', (source) => {
    const clean = sanitizeMatrixHtml(
      `<img data-mx-emoticon src="${source}" alt=":wave:">`,
    );
    expect(clean).not.toContain('<img');
    expect(clean).toContain(':wave:');
    expect(clean).not.toContain(source);
  });
});

// The send path shares one DOMPurify config with the render path — same allowlist, so
// the client can never emit a formatted_body its own renderer would strip — but none of
// the render-only normalisation, which has no business on the wire.
describe('sanitizeOutgoingHtml', () => {
  it('preserves a Matrix URI on the wire for other clients', () => {
    expect(
      sanitizeOutgoingHtml(
        '<a href="matrix:r/general:example.org">General</a>',
      ),
    ).toContain('href="matrix:r/general:example.org"');
  });

  it('does not add the renderer’s spoiler attributes', () => {
    // `tabindex`/`role` are in neither allowlist. They survive on the render side only
    // because they are set after DOMPurify's attribute filter — which is exactly why
    // spoiler normalisation had to move out of the shared hook.
    const clean = sanitizeOutgoingHtml('<span data-mx-spoiler>x</span>');

    expect(clean).toContain('data-mx-spoiler');
    expect(clean).not.toContain('tabindex');
    expect(clean).not.toContain('role=');
    expect(clean).not.toContain('mx-spoiler"');
  });

  it('still applies every security filter the render path does', () => {
    const clean = sanitizeOutgoingHtml(
      '<script>bad()</script>' +
        '<img src="https://attacker.test/x.gif" alt="leak">' +
        '<a href="javascript:steal()" target="_blank">x</a>' +
        '<span class="ion-page">y</span>',
    );

    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('attacker.test');
    // The image reduces to its alt text. It used to keep the element and lose only the src,
    // which is the src-less empty box the markdown renderer goes out of its way to avoid —
    // and every client prefers formatted_body, so the address was gone for good.
    expect(clean).not.toContain('<img');
    expect(clean).toContain('leak');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('target=');
    expect(clean).not.toContain('ion-page');
  });

  it('keeps the class tokens Matrix sanctions', () => {
    expect(
      sanitizeOutgoingHtml('<code class="language-python">x</code>'),
    ).toContain('language-python');
  });
});

// A fenced block is captioned with the language it declares, shown on hover. The caption
// is an ATTRIBUTE read back by CSS, not an element — see renderCodeBlocks for why.
describe('sanitizeMatrixHtml — code language label', () => {
  const langOf = (html: string) =>
    parse(html).querySelector('pre')?.getAttribute('language') ?? null;

  it('captions a fenced block with its language', () => {
    expect(
      langOf(
        sanitizeMatrixHtml(
          '<pre><code class="language-python">x = 1</code></pre>',
        ),
      ),
    ).toBe('python');
  });

  it('keeps the caption out of the message text', () => {
    // Load-bearing beyond tidiness: the edit-history diff compares the TEXT of two
    // rendered revisions, so a caption node would make a fence-language-only edit read as
    // a text change and would appear in every diff of a message containing code.
    const clean = sanitizeMatrixHtml(
      '<pre><code class="language-ts">let a = 1;</code></pre>',
    );

    expect(parse(clean).textContent).toBe('let a = 1;');
  });

  it('captions a language no grammar is loaded for', () => {
    // Knowing a block is elixir is useful even when we cannot colour it.
    expect(
      langOf(
        sanitizeMatrixHtml(
          '<pre><code class="language-elixir">IO.puts 1</code></pre>',
        ),
      ),
    ).toBe('elixir');
  });

  it('lowercases the declared language', () => {
    expect(
      langOf(
        sanitizeMatrixHtml('<pre><code class="language-JS">a</code></pre>'),
      ),
    ).toBe('js');
  });

  it('captions nothing when the block declares no language', () => {
    expect(
      langOf(sanitizeMatrixHtml('<pre><code>plain</code></pre>')),
    ).toBeNull();
  });

  it('does not caption an outgoing message', () => {
    // The caption is presentation; the wire format stays the Matrix-sanctioned shape.
    expect(
      sanitizeOutgoingHtml('<pre><code class="language-python">x</code></pre>'),
    ).not.toContain('language="python"');
  });
});

describe('sanitizeMatrixHtml — code blocks', () => {
  it('leaves code as plain text; colouring is applied later at the render leaf', () => {
    const clean = sanitizeMatrixHtml(
      '<pre><code class="language-python">x = 1</code></pre>',
    );

    expect(clean).not.toContain('tok-');
    expect(parse(clean).querySelector('code')?.textContent).toBe('x = 1');
  });
});

describe('sanitizeMatrixHtml — code line wrapping', () => {
  /** Parse a sanitized block and hand back its `<pre>`. */
  function render(html: string): HTMLElement {
    const host = document.createElement('div');
    host.innerHTML = sanitizeMatrixHtml(html);
    return host.querySelector('pre') as HTMLElement;
  }

  const fence = (source: string, lang = '') =>
    `<pre><code${lang ? ` class="language-${lang}"` : ''}>${source}</code></pre>`;

  const lineCount = (pre: HTMLElement) =>
    pre.querySelectorAll('.code-line').length;

  /** The `rows` marker now lives on the `code`, so each block answers for itself. */
  const rowsOf = (pre: HTMLElement) =>
    pre.querySelector('code')?.getAttribute('rows') ?? null;

  it('reproduces the source character for character', () => {
    // The invariant everything else here rests on. The wrappers must add no text: the
    // edit-history diff compares the TEXT of two rendered revisions, so a single stray
    // character would make every edit of a message containing code read as a change.
    const source = 'a = 1\n\n  b = 2\n';
    const pre = render(fence(source));

    expect(pre.textContent).toBe(source);
  });

  it('keeps the newlines outside the wrappers, as siblings', () => {
    // Not tidiness. Under `pre`'s `white-space: pre` these newlines are what break the
    // lines, which is what lets the wrappers stay inline — a block-level wrapper would turn
    // each one into a blank line of its own.
    const pre = render(fence('a\nb'));
    const code = pre.querySelector('code') as HTMLElement;

    const direct = [...code.childNodes].filter((n) => n.nodeType === 3);
    expect(direct.map((n) => n.textContent)).toEqual(['\n']);
    expect(lineCount(pre)).toBe(2);
  });

  it('wraps a block with no language, which the highlighter never sees', () => {
    // The reason the iteration was restructured: a bare fence carries no class at all, so
    // the old code-first query could not reach it. Numbering must not depend on whether we
    // happen to ship a grammar.
    expect(lineCount(render(fence('one\ntwo\nthree')))).toBe(3);
  });

  it('marks a block past the threshold, and leaves a short one unmarked', () => {
    // Content-derived, never preference-derived: the sanitized HTML is memoized per message
    // and shared by every viewer, so a per-user choice must stay in CSS.
    expect(rowsOf(render(fence('1\n2\n3\n4\n5')))).toBeNull();
    expect(rowsOf(render(fence('1\n2\n3\n4\n5\n6')))).toBe('6');
  });

  it('uses `rows`, an attribute Angular will not strip', () => {
    // Angular's [innerHTML] sanitizer runs again at the render leaf against a fixed
    // allowlist. `numbered` and `data-lines` are silently dropped there — invisible to this
    // spec, which parses the sanitizer's string output, and only visible in a browser.
    const pre = render(fence('1\n2\n3\n4\n5\n6'));

    expect(rowsOf(pre)).toBe('6');
    expect(pre.outerHTML).not.toContain('numbered');
    expect(pre.outerHTML).not.toContain('data-');
  });

  it('leaves a block whose newline is inside a child element alone', () => {
    // Grouping between TOP-LEVEL newlines would put two visual lines in one wrapper here,
    // and the numbering would then lie. The Matrix allowlist permits inline markup inside
    // <code>, so a sender can produce exactly this.
    const pre = render(
      '<pre><code><span class="mx-spoiler">a\nb</span></code></pre>',
    );

    expect(lineCount(pre)).toBe(0);
    expect(pre.hasAttribute('rows')).toBe(false);
  });

  it('wraps exactly at the cap and declines one line past it', () => {
    // Pinned at the boundary, not merely somewhere beyond it: a regression that tightened
    // the cap to 50 would silently stop numbering every ordinary listing while a test that
    // only checked 600 lines stayed green.
    expect(lineCount(render(fence('x\n'.repeat(500))))).toBe(500);
    expect(lineCount(render(fence('x\n'.repeat(501))))).toBe(0);
  });

  it('leaves a block past the cap unwrapped rather than building thousands of nodes', () => {
    const pre = render(fence('x\n'.repeat(600)));

    expect(lineCount(pre)).toBe(0);
    expect(rowsOf(pre)).toBeNull();
    expect(pre.textContent).toBe('x\n'.repeat(600));
  });

  it('does not count the trailing newline every real fence carries', () => {
    // marked and commonmark both close a fence with a newline inside `<code>`, so this is
    // the ordinary case rather than an edge one. Counting it numbered a blank row at the
    // foot of every block and tripped the threshold a line early — a five-line block was
    // numbered under a setting that says "over 5 lines".
    const pre = render(fence('1\n2\n3\n4\n5\n'));

    expect(lineCount(pre)).toBe(5);
    expect(rowsOf(pre)).toBeNull();
    expect(pre.textContent).toBe('1\n2\n3\n4\n5\n');

    const six = render(fence('1\n2\n3\n4\n5\n6\n'));
    expect(rowsOf(six)).toBe('6');
    expect(lineCount(six)).toBe(6);
    // No empty wrapper trailing the last real line.
    const wrappers = [...six.querySelectorAll('.code-line')];
    expect(wrappers[wrappers.length - 1]?.textContent).toBe('6');
  });

  it('lets each code child of one pre answer for itself', () => {
    // Sender-reachable: the Matrix allowlist permits two `<code>` children in one `<pre>`.
    // With the marker on the block it was last-writer-wins, so the short listing inherited
    // the long one's count and got numbered despite being under the threshold.
    const host = document.createElement('div');
    host.innerHTML = sanitizeMatrixHtml(
      '<pre><code>a\nb\nc</code><code>1\n2\n3\n4\n5\n6\n7</code></pre>',
    );
    const blocks = [...host.querySelectorAll('pre > code')];

    expect(blocks[0]?.getAttribute('rows')).toBeNull();
    expect(blocks[1]?.getAttribute('rows')).toBe('7');
    // Each wraps its own lines; the counter is reset per code, so neither continues the
    // other's numbering.
    expect(blocks[0]?.querySelectorAll('.code-line').length).toBe(3);
    expect(blocks[1]?.querySelectorAll('.code-line').length).toBe(7);
  });

  it('bounds the wrapped lines per MESSAGE, not only per block', () => {
    // The per-block cap is defeated by splitting, exactly as the tokenization budget above
    // already documents. 125 blocks each one line under the block cap is a single 64 KiB
    // event carrying ~62,000 spans, and that serialization is what the sanitize memo then
    // retains — it is bounded by entry count, not by bytes.
    const many = fence('x\n'.repeat(400)).repeat(10); // 10 blocks x 400 lines
    const host = document.createElement('div');
    host.innerHTML = sanitizeMatrixHtml(many);
    const wrapped = host.querySelectorAll('.code-line').length;

    expect(wrapped).toBeLessThanOrEqual(2_000);
    // Declined wholesale rather than truncated: every block that IS wrapped is wrapped
    // completely, so no listing is left half-numbered.
    expect(wrapped % 400).toBe(0);
    expect(wrapped).toBeGreaterThan(0);
  });

  it('sends none of it on the wire', () => {
    // Presentation only. The outgoing path applies none of the render passes, and this is
    // the assertion that keeps the wrappers on that side of the line.
    const outgoing = sanitizeOutgoingHtml(fence('1\n2\n3\n4\n5\n6'));

    expect(outgoing).not.toContain('code-line');
    expect(outgoing).not.toContain('rows=');
  });
});

/**
 * Mention pills. A mention is a person rather than a destination, so it is marked in the
 * rendered HTML and styled as a pill; a mention of the VIEWER is marked again so it can be
 * spotted while scrolling past.
 */
describe('sanitizeMatrixHtml mention pills', () => {
  const link = (id: string, label = id) =>
    `<a href="https://matrix.to/#/${id}">${label}</a>`;

  it('marks a matrix.to user link as a mention', () => {
    // Keyed off the href, which is right for the pill: a link to a user IS a mention of
    // them, and mentions written in Element render identically.
    expect(sanitizeMatrixHtml(link('@alice:hs', '@Alice'))).toContain(
      'class="mention"',
    );
  });

  it('marks only the viewer’s own pill in a message that mentions others too', () => {
    const body = parse(
      sanitizeMatrixHtml(
        link('@me:hs', '@Me') + link('@bob:hs', '@Bob'),
        '@me:hs',
      ),
    );

    expect(
      [...body.querySelectorAll('.mention--self')].map((pill) =>
        pill.getAttribute('title'),
      ),
    ).toEqual(['@me:hs']);
    expect(body.querySelectorAll('.mention')).toHaveLength(2);
  });

  it('leaves ordinary links and room links alone', () => {
    // Only a USER link is a mention; a room permalink is a destination.
    expect(
      sanitizeMatrixHtml(link('!r:hs', 'the room'), '@me:hs'),
    ).not.toContain('mention');
    expect(
      sanitizeMatrixHtml('<a href="https://example.test">a link</a>', '@me:hs'),
    ).not.toContain('mention');
  });

  it('cannot have the mention classes injected by the sender', () => {
    // The class allowlist strips anything but `language-*`/`mx-spoiler`, and this pass runs
    // on DOMPurify's output — so the sender's own class attributes never survive. This is
    // only half the forgery story; the other half is the test below.
    const hostile =
      '<span class="mention--self">not really you</span>' +
      '<a class="mention--self" href="https://example.test">nor this</a>';

    expect(sanitizeMatrixHtml(hostile, null)).not.toContain('mention--self');
  });

  it('cannot be made to look addressed to you by writing a link to you', () => {
    // The half that matters, and the reason `--self` is not keyed off the href: the sender
    // writes `formatted_body`, so anyone can put a link to your id in a message. Only the
    // event's `m.mentions` decides, and that is what a notification is decided on too.
    const spoof = link('@me:hs', 'totally addressed to you');

    expect(sanitizeMatrixHtml(spoof, null)).toContain('class="mention"');
    expect(sanitizeMatrixHtml(spoof, null)).not.toContain('mention--self');
  });

  it('does not serve one event’s marking to another with the same body', () => {
    // The sanitized-HTML cache is keyed by html; without the flag in the key, the first
    // event to render a given body would decide how every later one looks — including
    // across an account switch.
    const source = link('@me:hs', '@Me');

    expect(sanitizeMatrixHtml(source, '@me:hs')).toContain('mention--self');
    expect(sanitizeMatrixHtml(source, null)).not.toContain('mention--self');
  });
});

describe('mention pill text', () => {
  const link = (href: string, label: string) =>
    `<a href="${href}">${label}</a>`;

  it('names the linked user, never the text the sender wrote', () => {
    const html = sanitizeMatrixHtml(
      link('https://matrix.to/#/@mallory:evil.example', '@Alice (admin)'),
      null,
      { '@mallory:evil.example': 'Mallory' },
    );

    expect(html).toContain('>@Mallory</a>');
    expect(html).toContain('title="@mallory:evil.example"');
    expect(html).not.toContain('Alice');
  });

  it('shows the Matrix ID when the linked user has no known name', () => {
    const html = sanitizeMatrixHtml(
      link('https://matrix.to/#/@mallory:evil.example', '<b>@Alice</b>'),
    );

    expect(html).toContain('>@mallory:evil.example</a>');
    expect(html).not.toContain('Alice');
  });

  it('does not serve one name to another render of the same body', () => {
    const source = link('https://matrix.to/#/@a:hs', '@A');

    expect(sanitizeMatrixHtml(source, null, { '@a:hs': 'Ann' })).toContain(
      '>@Ann</a>',
    );
    expect(sanitizeMatrixHtml(source, null, { '@a:hs': 'Anna' })).toContain(
      '>@Anna</a>',
    );
  });

  const notUserIds = [
    ['no server name', 'https://matrix.to/#/%40Alice'],
    [
      'a trailing zero-width space',
      'https://matrix.to/#/%40alice%3Aexample.org%E2%80%8B',
    ],
    [
      'spaces and brackets',
      'https://matrix.to/#/%40Alice%20(admin)%3Aexample.org',
    ],
    ['a bidi override', 'https://matrix.to/#/%40%E2%80%AEnimda%3Aexample.org'],
    ['a malformed server name', 'https://matrix.to/#/%40alice%3Aexample..org'],
    ['no server in a matrix: URI', 'matrix:u/Alice'],
  ];
  for (const [shape, href] of notUserIds) {
    it(`leaves a link to an ID with ${shape} as a plain link`, () => {
      const html = sanitizeMatrixHtml(link(href, 'the text'));

      expect(html).not.toContain('mention');
      expect(html).not.toContain('title=');
      expect(html).toContain('>the text</a>');
      expect(linkedUserIds(link(href, 'x'))).toEqual([]);
    });
  }

  it('pills a link to a well-formed Matrix ID, port included', () => {
    const html = sanitizeMatrixHtml(
      link('https://matrix.to/#/%40alice.b_c%3Dd%3Aexample.org%3A8448', 'x'),
    );

    expect(html).toContain('class="mention"');
    expect(html).toContain('>@alice.b_c=d:example.org:8448</a>');
  });

  it('collects the names of linked users, from matrix.to and matrix: links', () => {
    const names = mentionNamesIn(
      link('https://matrix.to/#/@a:hs', 'x') +
        link('matrix:u/b:hs', 'y') +
        link('https://matrix.to/#/@ghost:hs', 'z') +
        link('https://matrix.to/#/!room:hs', 'room'),
      (userId) =>
        ({ '@a:hs': 'Ann', '@b:hs': 'Bob', '!room:hs': 'Room' })[userId],
    );

    expect(names).toEqual({ '@a:hs': 'Ann', '@b:hs': 'Bob' });
  });
});

// The hooks register on first use, not at import: each sanitiser must install them itself.
describe('DOMPurify hooks on first use', () => {
  const html = '<p title="t"><code class="language-js mx-spoiler">x</code></p>';
  const hooked = '<p><code class="language-js">x</code></p>';

  it('applies them when sanitizeOutgoingHtml is the first call in a fresh module', async () => {
    vi.resetModules();
    // resetModules keeps dompurify, and with it the hooks earlier tests installed.
    (await import('dompurify')).default.removeAllHooks();
    const fresh = await import('./message-html');
    expect(fresh.sanitizeOutgoingHtml(html)).toBe(hooked);
  });

  it('applies them when sanitizeMatrixHtml is the first call in a fresh module', async () => {
    vi.resetModules();
    // resetModules keeps dompurify, and with it the hooks earlier tests installed.
    (await import('dompurify')).default.removeAllHooks();
    const fresh = await import('./message-html');
    expect(fresh.sanitizeMatrixHtml(html)).toBe(hooked);
  });

  it('registers them once across calls', async () => {
    vi.resetModules();
    const { default: purify } = await import('dompurify');
    const addHook = vi.spyOn(purify, 'addHook');
    const fresh = await import('./message-html');
    fresh.sanitizeOutgoingHtml(html);
    fresh.sanitizeMatrixHtml(html);
    fresh.sanitizeOutgoingHtml(html);
    expect(addHook).toHaveBeenCalledTimes(2);
  });
});
