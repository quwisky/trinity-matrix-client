import { describe, expect, it } from 'vitest';
import { formattedText } from './formatted-text';

const HTML = 'org.matrix.custom.html';

const formattedOf = (body: unknown, formatted_body: unknown, more = {}) =>
  formattedText({ body, format: HTML, formatted_body, ...more });

describe('formattedText', () => {
  it('tells what a harmless body hides', () => {
    expect(formattedOf('Good morning', '<p>Go <b>away</b></p>')).toBe(
      'Go away',
    );
    expect(formattedOf('', 'Go away')).toBe('Go away');
  });

  it.each([
    ['the same words', 'Buy now', '<p>Buy <strong>now</strong></p>\n'],
    ['other line breaks', 'one\n\ntwo\nthree', '<p>one</p><p>two<br>three</p>'],
    ['a custom emoji', 'hi :cat:', 'hi <img alt=":cat:" title=":cat:">'],
    [
      'a bare link',
      'https://a.example',
      '<a href="https://a.example">https://a.example</a>',
    ],
    ['no text', 'Buy now', '<p> <br></p>'],
    [
      'only markup nobody sees',
      'Buy now',
      '<style>x</style><script>x</script>',
    ],
    ['something that is not text', 'Buy now', { html: 'Go away' }],
  ])('is null for %s', (_case, body, html) => {
    expect(formattedOf(body, html)).toBeNull();
  });

  it('is null for another format, which nobody shows', () => {
    expect(formattedOf('Buy now', 'Go away', { format: 'x.y' })).toBeNull();
    expect(formattedOf('Buy now', 'Go away', { format: undefined })).toBeNull();
  });

  it('puts each block on a line of its own', () => {
    expect(formattedOf('', '<ul>\n  <li>one</li>\n  <li>two</li>\n</ul>')).toBe(
      'one\ntwo',
    );
  });

  it.each([
    [
      'the address of a link',
      '<a href="https://x.example">Hi</a>',
      'Hi (https://x.example)',
    ],
    ['what stands for an image', '<img alt="Go" title="away">', 'Go, away'],
    [
      'an image in a link',
      '<a href="https://x.example"><img alt="Go"></a>',
      'Go (https://x.example)',
    ],
    [
      'the reason of a spoiler',
      '<span data-mx-spoiler="Go away">Hi</span>',
      'Hi (Go away)',
    ],
    ['a formula', '<span data-mx-maths="Go">Hi</span>', 'Hi (Go)'],
  ])('includes %s', (_case, html, text) => {
    expect(formattedOf('Hi', html)).toBe(text);
  });

  it.each([
    'https://matrix.to/#/@sam:hs',
    'https://matrix.to/#/%40sam%3Ahs',
    'matrix:u/sam:hs?action=chat',
  ])('leaves out the address of a mention, %s', (href) => {
    expect(formattedOf('Sam: hi', `<a href="${href}">Sam</a>: hi`)).toBeNull();
  });

  it("keeps a mention's address where it is shown", () => {
    const address = 'https://matrix.to/#/@sam:hs';

    expect(formattedOf('Hi', `Hi <img alt="${address}">`)).toBe(
      `Hi ${address}`,
    );
  });

  it.each([
    'https://matrix.to/#/#lounge:hs',
    'https://matrix.to/#/!room:hs/$event',
    'matrix:r/lounge:hs',
    'https://matrix.to/#/@go away',
    'https://matrix.to.example/#/@sam:hs',
  ])('keeps the address of any other link, %s', (href) => {
    expect(formattedOf('Sam', `<a href="${href}">Sam</a>`)).toBe(
      `Sam (${href})`,
    );
  });

  it.each([
    ['a title element', '<title>Go away</title>Hi'],
    ['a template', '<template><template>Go away</template></template>Hi'],
    ['a frameset', '<frameset></frameset>Go away Hi'],
  ])('finds text in %s', (_case, html) => {
    expect(formattedOf('Hi', html)).toMatch(/^Go away ?Hi$/);
  });

  it('keeps escaped markup as characters', () => {
    expect(formattedOf('Hi', '&lt;img src=x&gt;')).toBe('<img src=x>');
  });

  describe('a reply', () => {
    const reply = { 'm.relates_to': { 'm.in_reply_to': { event_id: '$1' } } };

    it.each([
      ['alone', '<mx-reply>Go away</mx-reply>Hi'],
      ['in a comment', '<!--<mx-reply>--><b>Go away</b><!--</mx-reply>-->Hi'],
      [
        'in an attribute',
        '<a name="<mx-reply>">Go away</a><a name="</mx-reply>"></a>Hi',
      ],
      ['after other text', 'Hi<mx-reply>Go away</mx-reply>'],
      ['that never ends', '<mx-reply>Go away Hi'],
      [
        'that ends twice',
        '<mx-reply><mx-reply></mx-reply>Go away</mx-reply>Hi',
      ],
      ['that ends in a block', '<mx-reply><div></mx-reply>Go away</div>Hi'],
      [
        'that ends in a style',
        '<mx-reply><style></mx-reply>Go away</style></mx-reply>Hi',
      ],
      [
        'that ends in a comment',
        '<mx-reply><!--</mx-reply>Go away--></mx-reply>Hi',
      ],
    ])('hides nothing by a quote %s', (_case, html) => {
      expect(formattedOf('Hi', html, reply)).toContain('Go away');
    });

    it('is shown as it reads with the quote and as it reads without it', () => {
      const html = '<mx-reply><style></mx-reply>Go away</style></mx-reply>Hi';

      expect(formattedOf('Hi', html, reply)).toBe('Hi\nGo awayHi');
    });

    it('is shown once, quote included, when the quote is an honest one', () => {
      const body = '> <@sam:hs> first\n\nBuy now';
      const html = '<mx-reply><blockquote>first</blockquote></mx-reply>Buy now';

      expect(formattedOf(body, html, reply)).toBe('first\nBuy now');
    });
  });

  it('tells a harmless body from the part of it that others see', () => {
    expect(formattedOf("Don't go away", 'go away')).toBe('go away');
  });
});
