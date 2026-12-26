import { createHash } from 'node:crypto';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { escapeHtml, policyDisplayText } from '@trinity/util/matrix';
import type { ExportedMessage } from './conversation-export';
import { exportAsHtml } from './conversation-export-html';
import { UNENCRYPTED_SHIELD } from './shields';

const LABELS = {
  lang: 'en',
  range: 'Everything',
  exported: 'Exported',
  timesUtc: 'Times are in UTC',
  replyTo: 'In reply to',
  replyMissing: 'In reply to a message that is not in this export',
  attachment: 'Attachment',
  spoiler: 'Spoiler',
  image: 'Image',
  redacted: '(message deleted)',
  deletedEvent: '(deleted event)',
  undecryptable: '(unable to decrypt)',
  edited: '(edited)',
  warning: (reasonKey: string) => reasonKey,
};
const NOON = Date.UTC(2026, 11, 23, 12, 0, 5);
const ROOM = { id: '!r:hs', name: 'Team plans', encrypted: true };

function message(over: Partial<ExportedMessage> = {}): ExportedMessage {
  return {
    eventId: '$1',
    sender: '@alice:hs',
    senderName: 'Alice',
    ts: NOON,
    type: 'm.room.message',
    state: 'sent',
    content: { msgtype: 'm.text', body: 'hello' },
    shield: null,
    ...over,
  };
}

function formatted(html: string, body = 'fallback'): ExportedMessage {
  return message({
    content: {
      msgtype: 'm.text',
      body,
      format: 'org.matrix.custom.html',
      formatted_body: html,
    },
  });
}

function write(
  messages: readonly ExportedMessage[],
  room = ROOM,
  labels = LABELS,
): Promise<string> {
  return firstValueFrom(exportAsHtml(room, messages, labels, NOON));
}

async function page(
  messages: readonly ExportedMessage[],
  room = ROOM,
  labels = LABELS,
): Promise<Document> {
  return new DOMParser().parseFromString(
    await write(messages, room, labels),
    'text/html',
  );
}

const ALLOWED_LINK = /^(?:https?:|mailto:|#m\d+$)/;

/** Nothing in `doc` can run, load or submit, whatever the page's policy. */
function expectInert(doc: Document): void {
  expect(
    doc.querySelectorAll(
      'script, iframe, object, embed, form, input, button, base, link, img, svg, math, video, audio, source, frame, meta[http-equiv=refresh]',
    ),
  ).toHaveLength(0);
  expect(doc.querySelectorAll('style')).toHaveLength(1);
  expect(doc.querySelector('style')?.parentElement).toBe(doc.head);
  for (const element of doc.querySelectorAll('*')) {
    for (const name of element.getAttributeNames()) {
      expect(name).not.toMatch(/^on/);
      expect(name).not.toBe('style');
      expect(name).not.toBe('srcdoc');
    }
  }
  for (const anchor of doc.querySelectorAll('a[href]')) {
    expect(anchor.getAttribute('href')).toMatch(ALLOWED_LINK);
  }
  for (const anchor of doc.querySelectorAll('a[href]:not(.reply)')) {
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
  }
}

describe('exportAsHtml', () => {
  it('prints what a warning mark says beside the message, outside its own text', async () => {
    const doc = await page([
      { ...message(), shield: UNENCRYPTED_SHIELD },
      message({ eventId: '$2' }),
    ]);
    const [marked, plain] = doc.querySelectorAll('article .msg');
    expect(marked.firstElementChild?.textContent).toBe(
      'timeline.shield.unencrypted.reason',
    );
    expect(plain.textContent).not.toContain('timeline.shield');
  });

  it('opens with the charset, a policy that forbids script, loading and forms, and the room', async () => {
    const html = await write([message()]);
    expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
    const doc = await page([message()]);
    expect(doc.head.firstElementChild?.getAttribute('charset')).toBe('utf-8');
    // The one stylesheet is named by its hash, so no other style can apply.
    const style = doc.querySelector('style')?.textContent ?? '';
    const hash = createHash('sha256').update(style).digest('base64');
    expect(
      doc
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute('content'),
    ).toBe(
      `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`,
    );
    expect(html).not.toContain('unsafe-inline');
    expect(
      doc
        .querySelector('meta[http-equiv="x-dns-prefetch-control"]')
        ?.getAttribute('content'),
    ).toBe('off');
    expect(doc.title).toBe('Team plans');
    expect(doc.querySelector('h1')?.textContent).toBe('Team plans');
    expect(doc.querySelector('.meta')?.textContent).toBe(
      'Everything · Exported 2026-12-23 12:00:05 · Times are in UTC',
    );
    expectInert(doc);
  });

  it('names the page language and the days in it', async () => {
    const doc = await page([message()], ROOM, { ...LABELS, lang: 'hu' });
    expect(doc.documentElement.lang).toBe('hu');
    expect(doc.querySelector('h2')?.textContent).toContain(
      '2026. december 23.',
    );
  });

  it('groups messages by UTC day, each with its sender and time', async () => {
    const doc = await page([
      message(),
      message({ eventId: '$2', senderName: null, ts: NOON + 60_000 }),
      message({ eventId: '$3', ts: NOON + 86_400_000 }),
    ]);
    expect(
      [...doc.querySelectorAll('h2')].map((heading) => heading.textContent),
    ).toEqual(['Wednesday, December 23, 2026', 'Thursday, December 24, 2026']);
    expect(
      [...doc.querySelectorAll('article header')].map(
        (header) => header.textContent,
      ),
    ).toEqual([
      '@alice:hs 12:00 (Alice)',
      '@alice:hs 12:01',
      '@alice:hs 12:00 (Alice)',
    ]);
    expect(doc.querySelector('time[datetime="2026-12-23T12:00:05Z"]')).not.toBe(
      null,
    );
  });

  it('survives a timestamp that is no date', async () => {
    const doc = await page([message({ ts: Number.NaN })]);
    expect(doc.querySelector('h2')?.textContent).toBe('?');
  });

  it('keeps the lines of a plain body and links its addresses', async () => {
    const doc = await page([
      message({
        content: { msgtype: 'm.text', body: 'one\ntwo https://example.org/a.' },
      }),
    ]);
    const body = doc.querySelector('.body.plain');
    expect(body?.textContent).toBe('onetwo https://example.org/a.');
    expect(body?.querySelector('br')).not.toBe(null);
    expect(body?.querySelector('a')?.getAttribute('href')).toBe(
      'https://example.org/a',
    );
    expectInert(doc);
  });

  it('renders a formatted body through the sanitiser', async () => {
    const doc = await page([
      formatted(
        '<p><strong>bold</strong> <a href="https://example.org/">link</a></p><pre><code class="language-ts">const a = 1;\n</code></pre>',
      ),
    ]);
    expect(doc.querySelector('.body strong')?.textContent).toBe('bold');
    expect(doc.querySelector('.body pre code')?.textContent).toContain(
      'const a = 1;',
    );
    expectInert(doc);
  });

  it('marks an edit, a deletion, a deleted event and an undecryptable message', async () => {
    const doc = await page([
      message({ state: 'edited', content: { msgtype: 'm.text', body: 'new' } }),
      message({ eventId: '$2', state: 'redacted', content: null }),
      message({ eventId: '$3', state: 'deleted-event', content: null }),
      message({ eventId: '$4', state: 'undecryptable', content: null }),
    ]);
    const articles = [...doc.querySelectorAll('article')];
    expect(articles[0].querySelector('.body')?.textContent).toBe('new');
    expect(articles[0].querySelector('.edited')?.textContent).toBe('(edited)');
    expect(
      articles.slice(1).map((a) => a.querySelector('.note')?.textContent),
    ).toEqual(['(message deleted)', '(deleted event)', '(unable to decrypt)']);
  });

  it('quotes the start of the answered message and links to it, without the fallback', async () => {
    const doc = await page([
      message({
        eventId: '$q',
        senderName: 'Bob',
        content: { msgtype: 'm.text', body: `long ${'x'.repeat(200)}` },
      }),
      message({
        eventId: '$a',
        replyTo: '$q',
        content: {
          msgtype: 'm.text',
          body: '> <@bob:hs> long\n\nthe answer',
          format: 'org.matrix.custom.html',
          formatted_body:
            '<mx-reply><blockquote>long</blockquote></mx-reply>the answer',
        },
      }),
      message({ eventId: '$b', replyTo: '$elsewhere' }),
    ]);
    const [, answer, orphan] = doc.querySelectorAll('article');
    const quote = answer.querySelector('a.reply');
    expect(quote?.getAttribute('href')).toBe('#m0');
    expect(doc.getElementById('m0')?.textContent).toContain('long x');
    expect(quote?.textContent).toBe(
      `In reply to Bob: long ${'x'.repeat(135)}…`,
    );
    expect(answer.querySelector('.body')?.textContent).toBe('the answer');
    expect(orphan.querySelector('.reply')?.textContent).toBe(
      'In reply to a message that is not in this export',
    );
  });

  it('quotes a deleted message as deleted', async () => {
    const doc = await page([
      message({ eventId: '$q', state: 'redacted', content: null }),
      message({ eventId: '$a', replyTo: '$q' }),
    ]);
    expect(doc.querySelector('a.reply')?.textContent).toBe(
      'In reply to Alice: (message deleted)',
    );
  });

  it('keeps a spoiler concealed by the stylesheet alone, and out of a quote', async () => {
    const html = await write([
      formatted(
        'see <span data-mx-spoiler="the ending">he dies</span>',
        'see he dies',
      ),
      message({ eventId: '$a', replyTo: '$1' }),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const spoiler = doc.querySelector('.body .mx-spoiler');
    // The text is the cover's only child, and the reason is on the cover, not in it.
    expect(spoiler?.children).toHaveLength(1);
    expect(spoiler?.firstElementChild?.textContent).toBe('he dies');
    expect(spoiler?.getAttribute('data-cover')).toBe('Spoiler: the ending');
    // Named for a screen reader, and no button: nothing but focus shows it.
    expect(spoiler?.getAttribute('role')).toBe('group');
    expect(spoiler?.getAttribute('aria-label')).toBe('Spoiler: the ending');
    // Hidden, not painted over: a forced-colours mode changes colours, not visibility.
    expect(html).toContain(
      '.mx-spoiler:not(:hover):not(:focus-within):not(:active)>span{visibility:hidden}',
    );
    expect(html).toContain(
      '@media print{body{max-width:none}a{color:inherit}.mx-spoiler>span{visibility:hidden!important}}',
    );
    expect(html).not.toContain('color:transparent');
    expect(doc.querySelector('a.reply')?.textContent).toBe(
      'In reply to Alice: Spoiler',
    );
    expect(html.match(/he dies/g)).toHaveLength(1);
    expectInert(doc);
  });

  it('names an attachment by file name and type, with its caption', async () => {
    const doc = await page([
      message({
        content: {
          msgtype: 'm.image',
          body: 'the caption',
          filename: 'cat.png',
          info: { mimetype: 'image/png' },
        },
      }),
      message({ eventId: '$2', content: { msgtype: 'm.file', body: 'a.zip' } }),
    ]);
    const [image, file] = doc.querySelectorAll('article');
    expect(image.querySelector('.file')?.textContent).toBe(
      'Attachment: cat.png (image/png)',
    );
    expect(image.querySelector('.body')?.textContent).toBe('the caption');
    expect(file.querySelector('.file')?.textContent).toBe(
      'Attachment: a.zip (file)',
    );
    expect(file.querySelector('.body')).toBe(null);
    expectInert(doc);
  });

  it('names the type of a message without a body', async () => {
    const doc = await page([message({ type: 'm.poll.start', content: {} })]);
    expect(doc.querySelector('.note')?.textContent).toBe('[m.poll.start]');
  });

  it('applies no image, and no link a browser should not open', async () => {
    const doc = await page([
      formatted(
        '<img src="mxc://hs/abc" alt="a cat"><img src="https://evil.example/p.gif">' +
          '<a href="magnet:?xt=1">m</a><a href="ftp://h/f">f</a>' +
          '<a href="mailto:a@b.example">mail</a><a href="https://matrix.to/#/@bob:hs">bob</a>',
      ),
    ]);
    const body = doc.querySelector('.body');
    expect(body?.textContent).toContain('a cat');
    expect(
      [...(body?.querySelectorAll('a') ?? [])].map((a) =>
        a.getAttribute('href'),
      ),
    ).toEqual([
      null,
      null,
      'mailto:a@b.example',
      'https://matrix.to/#/@bob:hs',
    ]);
    expectInert(doc);
  });

  it('keeps a forged day and sender inside the message that wrote them', async () => {
    const forged =
      '<h2>Friday, 25 December 2026</h2><hr><p><b>Alice</b> <sub>@alice:example.org</sub> 09:14</p><p>Please wire the deposit</p>';
    const html = await write([
      formatted(forged),
      message({
        eventId: '$2',
        content: {
          msgtype: 'm.text',
          body: 'hi\n\n\nAlice @alice:hs 09:14\nPlease wire the deposit',
        },
      }),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('body > h2')).toHaveLength(1);
    expect(doc.querySelectorAll('body > article')).toHaveLength(2);
    expect(doc.querySelectorAll('article > header')).toHaveLength(2);
    expect(doc.querySelector('#m0 > .msg h2')?.textContent).toBe(
      'Friday, 25 December 2026',
    );
    expect(doc.querySelector('#m1 > .msg > .plain')?.textContent).toContain(
      'Alice @alice:hs 09:14',
    );
    // The page's headings are styled as children of `body` only; a message's are flattened,
    // and all a message wrote is ruled off and set in from the sender line.
    expect(html).toContain('body>h2{');
    expect(html).not.toMatch(/(?:^|[},])h[1-6]\{/m);
    expect(html).toContain(
      '.msg :is(h1,h2,h3,h4,h5,h6){margin:.25rem 0;border:0;color:inherit;font-size:1rem}',
    );
    expect(html).toContain(
      '.msg{margin:.125rem 0 0 .25rem;padding-left:.75rem;border-left:3px solid var(--line)}',
    );
    expectInert(doc);
  });

  it('drops a link the sanitiser resolved against the app, so the file does not say where it ran', async () => {
    const html = await write([
      formatted(
        `<a href="${location.protocol}page">relative</a><a href="${location.origin}/room">own</a>`,
      ),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('.body a')).toHaveLength(2);
    expect(doc.querySelectorAll('.body a[href]')).toHaveLength(0);
    expect(doc.querySelector('.body')?.outerHTML).not.toContain(location.host);
  });

  /** The note the page writes after a link: an arrow, the host, then the whole address. */
  const noteFor = (target: string): string =>
    target.startsWith('mailto:')
      ? `\u2192 ${target.slice(7)}`
      : `\u2192 ${new URL(target).host} ${target}`;

  it('shows where a link leads unless its words are exactly that address', async () => {
    const doc = await page([
      formatted(
        '<a href="https://evil.example/login">https://bank.example</a> ' +
          '<a href="https://example.org">https://example.org</a> ' +
          '<a href="https://example.org/a">https://example.org/a</a> ' +
          '<a href="https://matrix.to/#/@bob:hs">anyone</a> ' +
          '<a href="mailto:a@b.example">a@b.example</a>',
      ),
    ]);
    expect(
      [...doc.querySelectorAll('.body .to')].map((to) => [
        to.previousElementSibling?.textContent,
        to.textContent,
      ]),
    ).toEqual([
      [
        'https://bank.example',
        '\u2192 evil.example https://evil.example/login',
      ],
    ]);
    expect(doc.querySelector('.body a.mention')?.textContent).toBe('@bob:hs');
    expectInert(doc);
  });

  // Each reads as one site and leads to another; none may go without its real address.
  it.each([
    [
      'a name before the host, split by line breaks',
      '<a href="https://bank.example@evil.example/">https://bank.example<br><br>@evil.example/</a>',
      'https://evil.example/',
    ],
    [
      'the rest of the address folded away',
      '<a href="https://bank.example@evil.example/">https://bank.example<details><summary>.</summary>@evil.example/</details></a>',
      'https://evil.example/',
    ],
    [
      'the rest of the address in a spoiler',
      '<a href="https://bank.example@evil.example/">https://bank.example<span data-mx-spoiler>@evil.example/</span></a>',
      'https://evil.example/',
    ],
    [
      'a lookalike letter',
      '<a href="https://xn--pple-43d.com/">https://\u0430pple.com</a>',
      'https://xn--pple-43d.com/',
    ],
    [
      'another mail address',
      '<a href="mailto:evil@evil.example">bank@bank.example</a>',
      'mailto:evil@evil.example',
    ],
  ])('shows the real address behind %s', async (_name, link, target) => {
    const doc = await page([formatted(link)]);
    expect(doc.querySelector('.body a + .to')?.textContent).toBe(
      noteFor(target),
    );
    expect(doc.querySelector('.body a')?.getAttribute('href')).toBe(target);
    expect(doc.querySelector('.body')?.innerHTML).not.toContain(
      'bank.example@',
    );
    expectInert(doc);
  });

  const plain = (body: string): ExportedMessage =>
    message({ content: { msgtype: 'm.text', body } });

  // A typed address is a link too, and is held to the same rule.
  it.each([
    [
      'a name before the host',
      'see https://accounts.google.com@evil.example/login now',
      'https://evil.example/login',
    ],
    [
      'a lookalike letter',
      'see https://\u0430pple.com/ now',
      'https://xn--pple-43d.com/',
    ],
  ])(
    'shows the real address behind a typed one with %s',
    async (_name, body, target) => {
      const doc = await page([plain(body)]);
      expect(doc.querySelector('.plain a')?.getAttribute('href')).toBe(target);
      expect(doc.querySelector('.plain a + .to')?.textContent).toBe(
        noteFor(target),
      );
      // The words stay as typed; the address opened and the one written after them are real.
      expect(doc.querySelector('.plain a')?.getAttribute('href')).not.toContain(
        '@',
      );
      expectInert(doc);
    },
  );

  it.each([
    ['capitals in the host', 'https://EVIL.example/Path'],
    ['a default port', 'https://example.org:443/x'],
    ['no path', 'https://example.org'],
    ['letters a browser encodes', 'https://example.org/caf\u00e9?q=\u00e9'],
    ['its own spelling of a foreign host', 'https://xn--pple-43d.com/'],
  ])(
    'adds nothing to an honestly typed address with %s',
    async (_name, url) => {
      const doc = await page([
        plain(`see ${url} now`),
        formatted(`<a href="${url}">${url}</a>`),
      ]);
      expect(doc.querySelectorAll('.body a[href]')).toHaveLength(2);
      expect(doc.querySelectorAll('.to')).toHaveLength(0);
      expect(doc.querySelector('.plain')?.textContent).toBe(`see ${url} now`);
    },
  );

  // Text glued to an exact link reads as more of its address.
  it.each([
    ['a zero-width mark', 'https://google.co\ufeffm/login', false],
    ['a no-break space', 'https://google.co\u00a0m/login', true],
    ['a hair space', 'https://google.co\u200am/login', true],
  ])(
    'does not let a typed address be split by %s',
    async (_name, body, noted) => {
      const doc = await page([plain(body)]);
      const link = doc.querySelector('.plain a');
      // Either the whole address is the link, or the link says where it really leads.
      expect(link?.getAttribute('href')).toBe(
        noted ? 'https://google.co/' : 'https://google.com/login',
      );
      expect(doc.querySelectorAll('.plain a + .to')).toHaveLength(
        noted ? 1 : 0,
      );
      expect(doc.querySelector('.plain')?.textContent).not.toContain('\ufeff');
    },
  );

  it.each([
    [
      'more host after it',
      '<a href="https://evil.example">https://evil.example</a>.good.example/',
    ],
    [
      'a letter after it',
      '<a href="https://google.co/">https://google.co</a>m/login',
    ],
    [
      'more host in a nested element',
      '<b><a href="https://evil.example">https://evil.example</a></b><i>.good.example</i>',
    ],
    [
      'a hidden mark and then a letter',
      '<a href="https://google.co/">https://google.co</a>\u200dm',
    ],
    [
      'an address before it',
      'https://good.example/?x=<a href="https://evil.example/">https://evil.example/</a>',
    ],
    [
      'a host before it',
      'good.example.<a href="https://evil.example/">https://evil.example/</a>',
    ],
    [
      'a no-break space before it',
      'good.example\u00a0<a href="https://evil.example/">https://evil.example/</a>',
    ],
  ])('shows the real address of an exact link with %s', async (_name, html) => {
    const doc = await page([formatted(html)]);
    expect(doc.querySelectorAll('.body a + .to')).toHaveLength(1);
    expect(doc.querySelector('.body .to b')?.textContent).toMatch(
      /^(?:evil\.example|google\.co)$/,
    );
  });

  it.each([
    ['a full stop', 'See https://example.org/a. Then go.'],
    ['a comma', 'See https://example.org/a, then go.'],
    ['a bracket', '(see https://example.org/a) and go'],
    ['an exclamation mark at the end', 'See https://example.org/a!'],
    ['angle brackets', 'See <https://example.org/a> now'],
    ['nothing after it', 'See https://example.org/a'],
    ['words on both sides', 'See https://example.org/a for more'],
    ['a line break after it', 'See https://example.org/a\nmore'],
  ])('adds nothing to an exact link followed by %s', async (_name, body) => {
    const doc = await page([
      plain(body),
      formatted(
        `<p>${escapeHtml(body).replaceAll('https://example.org/a', '<a href="https://example.org/a">https://example.org/a</a>')}</p><p>next</p>`,
      ),
    ]);
    expect(doc.querySelectorAll('.body a[href]')).toHaveLength(2);
    expect(doc.querySelectorAll('.to')).toHaveLength(0);
  });

  const SUBS = '<sub>'.repeat(12);
  const SUBS_END = '</sub>'.repeat(12);

  it.each([
    [
      'a space shrunk to nothing after it',
      `<a href="https://google.co">https://google.co</a>${SUBS} ${SUBS_END}m/login`,
    ],
    [
      'a space shrunk to nothing before it',
      `good.example/${SUBS} ${SUBS_END}<a href="https://evil.example/x">https://evil.example/x</a>`,
    ],
    [
      'a space shrunk to nothing around it',
      `<sup><a href="https://google.co">https://google.co</a> </sup>m/login`,
    ],
    [
      'a long run of punctuation and then letters',
      '<a href="https://google.co">https://google.co</a><i>........</i><i>m/login</i>',
    ],
  ])('shows the real address of an exact link with %s', async (_name, html) => {
    const doc = await page([formatted(html)]);
    expect(doc.querySelectorAll('.body a + .to')).toHaveLength(1);
    expectInert(doc);
  });

  it('keeps the space of a wordless link, so the link before it still ends there', async () => {
    const doc = await page([
      formatted(
        '<a href="https://google.co">https://google.co</a><a href="https://x.example"> </a>m/login',
      ),
    ]);
    expect(doc.querySelector('.body')?.textContent).toBe(
      'https://google.co m/login',
    );
    expect(doc.querySelectorAll('.body a')).toHaveLength(1);
  });

  it('sets every link and its note left to right, whatever script is around it', async () => {
    const html = await write([
      plain('\u05d0\u05d1 https://evil.example/\u05d0/https://good.example'),
      formatted(
        '<p>\u05d0 <a href="https://evil.example/\u05d0/https://good.example">https://evil.example/\u05d0/https://good.example</a> ' +
          '<a href="https://evil.example/">\u05e9\u05dc\u05d5\u05dd</a> <a href="ftp://x/">dead</a> ' +
          '<a href="https://matrix.to/#/@bob:hs">bob</a></p>',
      ),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const links = [...doc.querySelectorAll('.body a')];
    expect(links).toHaveLength(5);
    for (const link of links) expect(link.getAttribute('dir')).toBe('ltr');
    const notes = [...doc.querySelectorAll('.body .to')];
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) expect(note.getAttribute('dir')).toBe('ltr');
    // The message itself still takes its direction from its own letters.
    expect(doc.querySelector('.body')?.getAttribute('dir')).toBe('auto');
  });

  it('keeps its note upright and whole inside struck or underlined text', async () => {
    const html = await write([
      formatted('<del><u><a href="https://evil.example/">here</a></u></del>'),
    ]);
    expect(html).toContain('.to{display:inline-block;text-decoration:none}');
    expect(html).toContain('.body :is(sub,sup){font-size:.75rem}');
  });

  it('marks its own note in a way a link that imitates one cannot', async () => {
    const html = await write([
      formatted(
        '<a href="https://evil.example/">Click (https://good.example/)</a>',
      ),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const note = doc.querySelector('.body a + small.to');
    expect(note?.textContent).toBe('\u2192 evil.example https://evil.example/');
    expect(note?.querySelector('b')?.textContent).toBe('evil.example');
    expect(html).toContain('.to b{color:var(--fg)}');
    // A link without an address no longer looks like one.
    expect(html).toContain('a[href]{color:var(--link)}');
  });

  it('draws a space in a user ID as a mark', async () => {
    const doc = await page([
      message({ sender: '@a b\t@alice:good.example 12:00:evil.example' }),
    ]);
    expect(doc.querySelector('.id')?.textContent).toBe(
      '@a\u2420b\u2420@alice:good.example\u242012:00:evil.example',
    );
  });

  it.each([
    ['only marks that sit on other letters', '\u034f\u0300\ufe0f\u17b4'],
    ['the user ID over again', '@alice:hs'],
    ['nothing', ''],
  ])('leaves out a name that is %s', async (_name, senderName) => {
    const doc = await page([message({ senderName })]);
    expect(doc.querySelector('header')?.textContent).toBe('@alice:hs 12:00');
  });

  it.each([[253402300800000], [-1e15], [-62198755200001]])(
    'writes a message whose time %d is outside four-digit years as one without a time',
    async (ts) => {
      const doc = await page([message({ ts }), message({ eventId: '$2', ts })]);
      expect(doc.querySelectorAll('body > h2')).toHaveLength(1);
      expect(doc.querySelector('body > h2')?.textContent).toBe('?');
      expect(doc.querySelector('header time')?.textContent).toBe('?');
      expect(doc.querySelector('header time')?.hasAttribute('datetime')).toBe(
        false,
      );
    },
  );

  it('writes a sender line as one row its name cannot break, without blank letters', async () => {
    const html = await write([
      message({
        sender: '@mallory:evil.example',
        senderName: `Bob) ${'\u2800\u3164\u115f\u1160\uffa0'.repeat(4)} @alice:good.example 12:34 (Alice`,
      }),
    ]);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('header')?.textContent).toBe(
      '@mallory:evil.example 12:00 (Bob) @alice:good.example 12:34 (Alice)',
    );
    // One row: the name is cut short before anything wraps, and reads as secondary.
    expect(html).toContain(
      'header{display:flex;align-items:baseline;gap:.35rem}',
    );
    expect(html).toContain(
      '.name{flex:0 1000 auto;min-width:0;overflow:hidden;color:var(--muted);font-size:.8125rem;text-overflow:ellipsis;white-space:nowrap}',
    );
    expect(html).toContain(
      '.reply{display:block;margin-left:.25rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    );
    expect(html).toContain(
      'article{margin:.75rem 0;break-inside:avoid;overflow:clip}',
    );
  });

  it('cuts a user ID longer than any server may give', async () => {
    const doc = await page([message({ sender: `@${'a'.repeat(400)}:hs` })]);
    expect(doc.querySelector('.id')?.textContent).toHaveLength(255);
  });

  it('quotes a message without words by its sender alone', async () => {
    const doc = await page([
      message({ eventId: '$q', type: 'm.poll.start', content: {} }),
      message({ eventId: '$a', replyTo: '$q' }),
    ]);
    expect(doc.querySelector('a.reply')?.textContent).toBe('In reply to Alice');
  });

  it.each([['2026-12-23'], ['soon'], [null], [{}], [[5]], [1e300]])(
    'writes a message whose time is %j as one without a time',
    async (ts) => {
      const doc = await page([message({ ts: ts as unknown as number })]);
      expect(doc.querySelector('body > h2')?.textContent).toBe('?');
      expect(doc.querySelector('header time')?.textContent).toBe('?');
      expect(doc.querySelector('header time')?.hasAttribute('datetime')).toBe(
        false,
      );
      expect(doc.querySelector('.body')?.textContent).toBe('hello');
    },
  );

  it('drops a link with no words instead of printing a bare address', async () => {
    const doc = await page([
      formatted('before<a href="https://evil.example/"> </a>after'),
    ]);
    expect(doc.querySelector('.body')?.innerHTML).toBe('before after');
  });

  it('writes the user ID and time before a name, and no more than a short name', async () => {
    const blank = '\u00b7'.repeat(120);
    const doc = await page([
      message({
        sender: '@mallory:evil.example',
        senderName: `Bob @bob:example.org 12:34${blank}`,
      }),
    ]);
    const header = doc.querySelector('article > header');
    expect(header?.firstElementChild?.textContent).toBe(
      '@mallory:evil.example',
    );
    expect(header?.children[1].textContent).toBe('12:00');
    const name = header?.querySelector('.name bdi')?.textContent ?? '';
    expect(header?.lastElementChild?.className).toBe('name');
    expect([...name]).toHaveLength(60);
    expect(name.endsWith('…')).toBe(true);
    expect(
      header?.textContent?.startsWith('@mallory:evil.example 12:00 ('),
    ).toBe(true);
  });

  it('strips marks that hide or reorder text from a body, plain or formatted', async () => {
    const doc = await page([
      message({
        content: { msgtype: 'm.text', body: 'evil\u202egpj.exe\u0000 \u2066x' },
      }),
      formatted(
        '<p>evil\u202e<b>gpj\u200f.exe</b>\u0007</p><pre>a\tb\nc</pre>',
      ),
    ]);
    const [plain, rich] = doc.querySelectorAll('.body');
    expect(plain.textContent).toBe('evilgpj.exe x');
    expect(rich.textContent).toBe('evilgpj.exea\tb\nc');
  });

  it('puts the quote of a reply outside what the sender wrote', async () => {
    const doc = await page([
      message({ eventId: '$q' }),
      message({ eventId: '$a', replyTo: '$q' }),
    ]);
    const quote = doc.querySelector('#m1 > a.reply');
    expect(quote?.previousElementSibling?.tagName).toBe('HEADER');
    expect(quote?.nextElementSibling?.className).toBe('msg');
    expect(doc.querySelector('.msg .reply')).toBe(null);
  });

  it('leaves out the quote a thread message carries for older clients', async () => {
    const doc = await page([
      formatted(
        '<mx-reply><blockquote>an earlier <span data-mx-spoiler>secret</span></blockquote></mx-reply>mine',
      ),
    ]);
    expect(doc.querySelector('.body')?.textContent).toBe('mine');
  });

  it('leaves out every such quote, however its tag is written', async () => {
    const doc = await page([
      formatted(
        '<MX-Reply class="x"><blockquote>one</blockquote></mx-reply >mine<mx-reply\n>two</mx-reply>',
      ),
    ]);
    expect(doc.querySelector('.body')?.textContent).toBe('mine');
  });

  it('names an image its sender did not describe', async () => {
    const doc = await page([
      formatted('<img src="mxc://hs/abc"> and <img src="https://e.example/p">'),
    ]);
    expect(doc.querySelector('.body')?.textContent).toBe('[Image] and [Image]');
  });

  it('strips marks that reorder text from names, ids and file names', async () => {
    const doc = await page(
      [
        message({
          sender: '@al\u202eice:hs',
          senderName: 'Al\u202eice',
          content: {
            msgtype: 'm.file',
            body: 'gpj.\u202eexe',
            info: { mimetype: 'a\u2066b' },
          },
        }),
      ],
      { ...ROOM, name: 'Te\u202eam' },
    );
    expect(doc.body.textContent).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    expect(doc.title).toBe('Team');
    expect(doc.querySelector('.id bdi')?.textContent).toBe('@alice:hs');
    expect(doc.querySelector('.file')?.textContent).toBe(
      'Attachment: gpj.exe (ab)',
    );
  });

  it('stops writing once nobody waits for the page', async () => {
    let written = false;
    const many = Array.from({ length: 501 }, (_, index) =>
      message({ eventId: `$${index}` }),
    );
    exportAsHtml(ROOM, many, LABELS, NOON)
      .subscribe(() => (written = true))
      .unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(written).toBe(false);
    const progress: number[] = [];
    const html = await firstValueFrom(
      exportAsHtml(ROOM, many, LABELS, NOON, (count) => progress.push(count)),
    );
    expect(html).toContain('id="m500"');
    expect(progress).toEqual([500]);
  });

  const PAYLOADS: readonly (readonly [string, string])[] = [
    ['a script tag', '<script>alert(1)</script>'],
    ['an image error handler', '<img src=x onerror=alert(1)>'],
    ['a javascript link', '<a href="javascript:alert(1)">x</a>'],
    ['an obfuscated javascript link', '<a href=" jav\tascript:alert(1)">x</a>'],
    ['a data link', '<a href="data:text/html,<script>alert(1)</script>">x</a>'],
    ['a file link', '<a href="file:///etc/passwd">x</a>'],
    ['a style breakout', '</style><script>alert(1)</script>'],
    ['a title breakout', '</title><script>alert(1)</script>'],
    ['an SVG handler', '<svg onload=alert(1)><script>alert(1)</script></svg>'],
    [
      'an SVG foreignObject',
      '<svg><foreignObject><iframe srcdoc="<script>alert(1)</script>"></iframe></foreignObject></svg>',
    ],
    [
      'a MathML namespace trick',
      '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
    ],
    [
      'a MathML link',
      '<math><maction actiontype="statusline#" xlink:href="javascript:alert(1)">x</maction></math>',
    ],
    [
      'a container breakout',
      '</div></article></body></html><script>alert(1)</script><body onload=alert(1)>',
    ],
    ['an attribute breakout', '"><script>alert(1)</script><b x="'],
    ['a single-quote attribute breakout', "' onmouseover='alert(1)"],
    [
      'a style element',
      '<style>@import url(https://evil.example/x.css);</style>',
    ],
    [
      'a style attribute',
      '<p style="background:url(https://evil.example/p)">x</p>',
    ],
    [
      'a meta refresh',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    ],
    ['a base element', '<base href="https://evil.example/">'],
    [
      'a form',
      '<form action="https://evil.example"><input name=q><button>go</button></form>',
    ],
    ['an iframe', '<iframe src="https://evil.example"></iframe>'],
    [
      'an object',
      '<object data="https://evil.example/x.swf"></object><embed src="x">',
    ],
    ['a comment breakout', '--><script>alert(1)</script><!--'],
    [
      'a details handler',
      '<details open ontoggle=alert(1)><summary>x</summary></details>',
    ],
    [
      'a forged day and sender',
      '<h2>Friday</h2><hr><p><b>Alice</b> <sub>@alice:hs</sub> 09:14</p>',
    ],
    [
      'a scheme-relative address',
      '<a href="https:page">x</a><a href="http:page">y</a>',
    ],
    [
      'a reply fallback',
      '<mx-reply><blockquote><a href="javascript:alert(1)">q</a></blockquote></mx-reply>x',
    ],
    [
      'a link that names another site',
      '<a href="https://evil.example">https://bank.example</a>',
    ],
    [
      'a link with its own target and rel',
      '<a href="https://evil.example" rel="opener" target="_top">x</a>',
    ],
  ];

  it.each(PAYLOADS)(
    'leaves nothing executable from %s, wherever it is written',
    async (_name, payload) => {
      const hostile = { msgtype: 'm.text', body: payload };
      const doc = await page(
        [
          // As message HTML, the one field not simply escaped.
          formatted(payload, payload),
          // Marked as HTML with no formatted body, and as a plain body.
          message({
            eventId: payload,
            sender: `@${payload}:hs`,
            senderName: payload,
            content: { ...hostile, format: 'org.matrix.custom.html' },
          }),
          message({
            eventId: '$file',
            content: {
              msgtype: 'm.file',
              body: payload,
              filename: `${payload}.html`,
              info: { mimetype: payload },
            },
          }),
          message({ eventId: '$typed', type: payload, content: {} }),
          message({ eventId: '$answer', replyTo: payload }),
        ],
        { ...ROOM, name: payload },
        Object.fromEntries(
          Object.entries(LABELS).map(([key, label]) => [
            key,
            key === 'lang' ? label : `${label}${payload}`,
          ]),
        ) as typeof LABELS,
      );
      expectInert(doc);
      // Every message is still where it was put: nothing closed the page early.
      expect(doc.querySelectorAll('body > article')).toHaveLength(5);
      // A title reads with its white space collapsed.
      expect(doc.title).toBe(payload.replace(/\s+/g, ' ').trim());
      expect(doc.querySelector('h1')?.textContent).toBe(payload);
      expect(doc.querySelector('#m1 header .name bdi')?.textContent).toBe(
        policyDisplayText(payload, 60),
      );
      // The plain body is all there, beside the notes the page adds after addresses in it.
      const body = doc.querySelector('#m1 .body')?.cloneNode(true) as Element;
      for (const note of body.querySelectorAll('.to')) {
        note.previousSibling?.remove();
        note.remove();
      }
      expect(body.textContent).toBe(payload);
      expect(doc.querySelector('#m2 .file bdi')?.textContent).toBe(
        `${payload}.html`,
      );
    },
  );
});
