import { describe, expect, it } from 'vitest';
import { sanitizeMatrixHtml, sanitizeOutgoingHtml } from './message-html';

function parse(html: string): HTMLElement {
  const element = document.createElement('div');
  element.innerHTML = html;
  return element;
}

const images = (count: number, emoji = false): string =>
  Array.from(
    { length: count },
    (_, i) =>
      `<img ${emoji ? 'data-mx-emoticon ' : ''}src="mxc://hs/${emoji ? 'e' : 'i'}${i}" alt="${emoji ? 'e' : 'i'}${i}">`,
  ).join('');

describe('inline images in formatted bodies', () => {
  it('marks an mxc image for the render leaf and moves its source off src', () => {
    const image = parse(
      sanitizeMatrixHtml(
        '<img src="mxc://hs/pic" width="400" height="900" alt="A tall picture">',
      ),
    ).querySelector('img');

    expect(image?.classList.contains('mx-image')).toBe(true);
    expect(image?.hasAttribute('src')).toBe(false);
    expect(image?.getAttribute('data-mx-src')).toBe('mxc://hs/pic');
    expect(image?.getAttribute('width')).toBe('400');
    expect(image?.getAttribute('height')).toBe('900');
    expect(image?.getAttribute('role')).toBe('button');
    expect(image?.getAttribute('tabindex')).toBe('0');
    expect(image?.getAttribute('alt')).toBe('A tall picture');
  });

  it('leaves an image without alt text for the render leaf to name', () => {
    const image = parse(
      sanitizeMatrixHtml('<img src="mxc://hs/pic">'),
    ).querySelector('img');

    expect(image?.hasAttribute('alt')).toBe(false);
    expect(image?.hasAttribute('aria-label')).toBe(false);
  });

  it('leaves an image inside a link to the link', () => {
    const image = parse(
      sanitizeMatrixHtml(
        '<a href="https://example.org/full"><img src="mxc://hs/thumb" alt="thumb"></a>',
      ),
    ).querySelector('img');

    expect(image?.classList.contains('mx-image')).toBe(true);
    expect(image?.hasAttribute('role')).toBe(false);
    expect(image?.hasAttribute('tabindex')).toBe(false);
    expect(image?.hasAttribute('aria-label')).toBe(false);
  });

  it.each([
    'data:image/png;base64,iVBORw0KGgo=',
    'blob:https://example.org/1',
    'https://tracker.example/pixel.png',
    'mxc://no-media-id',
    'javascript:x',
    '//host/x',
    'MXC://hs/x',
    ' mxc://hs/x',
    '\u0001mxc://hs/x',
    'mxc://hs/a/b',
    'mxc://hs/../x',
  ])('turns an image from %j into its alt text', (source) => {
    const clean = sanitizeMatrixHtml(
      `<img src="${source}" alt="what it showed">`,
    );

    expect(parse(clean).querySelector('img')).toBeNull();
    expect(clean).toContain('what it showed');
    expect(clean).not.toContain(source);
  });

  it.each([
    ['a remote image', '<img src="https://tracker.example/pixel.png">'],
    ['a data: image', '<img src="data:image/png;base64,iVBORw0KGgo=">'],
    ['a blob: image', '<img src="blob:https://example.org/1" alt="  ">'],
    ['an image with no source', '<img alt="">'],
  ])('leaves %s without alt text for the render leaf to name', (_, html) => {
    const clean = parse(sanitizeMatrixHtml(`<p>before ${html} after</p>`));

    expect(clean.querySelector('img')).toBeNull();
    expect(clean.querySelectorAll('span.mx-unnamed-image:empty')).toHaveLength(
      1,
    );
    expect(clean.textContent).toBe('before  after');
  });

  it('leaves an image over the cap without alt text for the render leaf to name', () => {
    const clean = parse(
      sanitizeMatrixHtml(images(10) + '<img src="mxc://hs/over">'),
    );

    expect(clean.querySelectorAll('img.mx-image')).toHaveLength(10);
    expect(clean.querySelectorAll('span.mx-unnamed-image')).toHaveLength(1);
  });

  it('marks an unshowable custom emoji without alt text apart from an image', () => {
    const clean = parse(
      sanitizeMatrixHtml('<img data-mx-emoticon src="https://x.example/e">'),
    );

    expect(clean.innerHTML).toBe('<span class="mx-unnamed-emoji"></span>');
  });

  it('keeps an unshowable custom emoji with empty alt text empty', () => {
    expect(
      sanitizeMatrixHtml('<img data-mx-emoticon alt="" src="https://x/e">'),
    ).toBe('');
  });

  it.each([
    ['a blocked source', '', '<img src="https://x/y.png">'],
    ['an image over the cap', images(10), '<img src="mxc://hs/over">'],
    ['a custom emoji', '', '<img data-mx-emoticon src="https://x/e">'],
  ])(
    'drops an unnamed image from %s inside a code block, which stays numbered',
    (_, before, image) => {
      const block = (inCode: string): Element =>
        parse(
          sanitizeMatrixHtml(
            `${before}<pre><code class="language-js">a\nb\nc\nd\ne\nf\ng${inCode}</code></pre>`,
          ),
        ).querySelector('pre code') as Element;
      const code = block(image);

      expect(code.querySelector('[class^="mx-unnamed-"]')).toBeNull();
      expect(code.querySelectorAll('.code-line')).toHaveLength(7);
      expect(code.getAttribute('rows')).toBe('7');
      expect(code.textContent).toBe('a\nb\nc\nd\ne\nf\ng');
    },
  );

  it('drops an unnamed image in a maths fallback inside code', () => {
    expect(
      sanitizeMatrixHtml(
        '<code><span data-mx-maths="x"><img src="mxc://hs/a"></span></code>',
      ),
    ).not.toContain('mx-unnamed-');
  });

  it('drops an unnamed unshowable image inside inline code', () => {
    expect(
      sanitizeMatrixHtml('<code>a<img src="https://x/y.png">b</code>'),
    ).toBe('<code>ab</code>');
  });

  it.each([
    '<span class="mx-unnamed-image">x</span>',
    '<span class="mx-unnamed-emoji"></span>',
    '<code class="language-js mx-unnamed-image">x</code>',
  ])('keeps no unnamed-image marker a sender forges in %s', (html) => {
    expect(sanitizeMatrixHtml(html)).not.toContain('mx-unnamed-');
  });

  it('keeps none of the render markup a sender forges', () => {
    const forged =
      '<img src="mxc://hs/a" class="mx-image" data-mx-src="mxc://other/b" role="button" aria-label="x">';
    const alone = parse(sanitizeMatrixHtml(forged)).querySelector('img');
    const linked = parse(
      sanitizeMatrixHtml(`<a href="https://example.org/">${forged}</a>`),
    ).querySelector('img');

    expect(alone?.getAttribute('data-mx-src')).toBe('mxc://hs/a');
    expect(alone?.hasAttribute('aria-label')).toBe(false);
    expect(linked?.getAttribute('data-mx-src')).toBe('mxc://hs/a');
    expect(linked?.hasAttribute('role')).toBe(false);
    expect(linked?.hasAttribute('aria-label')).toBe(false);
  });

  it('treats an image in an anchor without href as outside a link', () => {
    const image = parse(
      sanitizeMatrixHtml('<a><img src="mxc://hs/pic" alt="p"></a>'),
    ).querySelector('img');

    expect(image?.getAttribute('role')).toBe('button');
    expect(image?.getAttribute('tabindex')).toBe('0');
  });

  it.each(['100%', '1e9', '-5', '123456', ' '])(
    'drops a sender size of %j',
    (size) => {
      const image = parse(
        sanitizeMatrixHtml(
          `<img src="mxc://hs/pic" width="${size}" height="${size}" alt="p">`,
        ),
      ).querySelector('img');

      expect(image?.hasAttribute('width')).toBe(false);
      expect(image?.hasAttribute('height')).toBe(false);
    },
  );

  it('treats whitespace-only alt text as none', () => {
    const image = parse(
      sanitizeMatrixHtml('<img src="mxc://hs/pic" alt="   ">'),
    ).querySelector('img');

    expect(image?.hasAttribute('alt')).toBe(false);
  });

  it('shows at most 10 inline images and the rest as their alt text', () => {
    const clean = parse(sanitizeMatrixHtml(images(12)));

    expect(clean.querySelectorAll('img.mx-image')).toHaveLength(10);
    expect(clean.textContent).toBe('i10i11');
  });

  it('counts emoji apart from images', () => {
    const clean = parse(sanitizeMatrixHtml(images(12, true) + images(10)));

    expect(clean.querySelectorAll('img.mx-emoticon')).toHaveLength(12);
    expect(clean.querySelectorAll('img.mx-image')).toHaveLength(10);
  });

  it('sends the mxc source and none of the render markup', () => {
    const outgoing = sanitizeOutgoingHtml('<img src="mxc://hs/pic" alt="a">');

    expect(outgoing).toContain('src="mxc://hs/pic"');
    expect(outgoing).not.toContain('data-mx-src');
    expect(outgoing).not.toContain('mx-image');
    expect(outgoing).not.toContain('role=');
  });
});
