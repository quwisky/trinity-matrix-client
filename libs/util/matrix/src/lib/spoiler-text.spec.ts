import { describe, expect, it } from 'vitest';
import {
  ENGLISH_SPOILER_LABEL,
  spoilerLabelOf,
  spoilerSafeText,
} from './spoiler-text';

const html = (formatted_body: string, body = 'the butler did it') => ({
  body,
  format: 'org.matrix.custom.html',
  formatted_body,
});

describe('spoilerSafeText', () => {
  it('reads a message with no formatted body as its body', () => {
    expect(spoilerSafeText({ body: 'hello' })).toBe('hello');
  });

  it('reads a formatted message with no spoiler as its body, without a reply quote', () => {
    expect(
      spoilerSafeText(
        html(
          '<mx-reply><blockquote>quoted</blockquote></mx-reply><b>hi</b>',
          '> <@a:hs> quoted\n\nhi',
        ),
      ),
    ).toBe('hi');
  });

  it('reads a body that is not text as empty', () => {
    expect(spoilerSafeText({ body: 1 })).toBe('');
  });

  it('labels a message that is one spoiler', () => {
    expect(
      spoilerSafeText(html('<span data-mx-spoiler>the butler did it</span>')),
    ).toBe('Spoiler');
  });

  it('keeps the text around a spoiler', () => {
    expect(
      spoilerSafeText(
        html('I think <span data-mx-spoiler>the butler</span> did it'),
      ),
    ).toBe('I think Spoiler did it');
  });

  it('labels a spoiler with its reason', () => {
    expect(
      spoilerSafeText(
        html('<span data-mx-spoiler="the ending">the butler did it</span>'),
      ),
    ).toBe('Spoiler: the ending');
  });

  it('labels nested spoilers once', () => {
    expect(
      spoilerSafeText(
        html(
          'so <span data-mx-spoiler>the <span data-mx-spoiler>butler</span> did it</span>!',
        ),
      ),
    ).toBe('so Spoiler!');
  });

  it('labels each of several spoilers', () => {
    expect(
      spoilerSafeText(
        html(
          '<span data-mx-spoiler>the butler</span> and <span data-mx-spoiler="who">the maid</span>',
        ),
      ),
    ).toBe('Spoiler and Spoiler: who');
  });

  it('hides everything after a spoiler that is never closed, as the timeline does', () => {
    expect(
      spoilerSafeText(html('who? <span data-mx-spoiler>the butler did it')),
    ).toBe('who? Spoiler');
  });

  it('finds a spoiler whatever the case of its attribute or its element', () => {
    expect(
      spoilerSafeText(html('<P DATA-MX-SPOILER>the butler did it</P>')),
    ).toBe('Spoiler');
  });

  it('reads an edit event from its new content, which carries the text a second time', () => {
    expect(
      spoilerSafeText({
        body: '* who? the butler did it',
        'm.new_content': html(
          'who? <SPAN DATA-MX-SPOILER>the butler did it</SPAN>',
        ),
      }),
    ).toBe('who? Spoiler');
  });

  it('leaves out the reply quote and puts lines on their own', () => {
    expect(
      spoilerSafeText(
        html(
          '<mx-reply><blockquote>quoted</blockquote></mx-reply><p>one</p><p>two<br><span data-mx-spoiler>three</span></p>',
        ),
      ),
    ).toBe('one\ntwo\nSpoiler');
  });

  it('keeps cells, a block that is a spoiler and a custom emoji apart from the text beside them', () => {
    expect(
      spoilerSafeText(
        html(
          '<table><tr><td>a</td><td>b</td></tr></table><span data-mx-spoiler>x</span>',
        ),
      ).replace(/\s+/g, ' '),
    ).toBe('a b Spoiler');
    expect(spoilerSafeText(html('<div data-mx-spoiler>x</div>after'))).toBe(
      'Spoiler\nafter',
    );
    expect(
      spoilerSafeText(
        html(
          '<img data-mx-emoticon alt=":wave:" src="mxc://hs/a"> <span data-mx-spoiler>x <img data-mx-emoticon alt=":butler:" src="mxc://hs/b"></span>',
        ),
      ),
    ).toBe(':wave: Spoiler');
  });

  it('reads a message that only writes about the attribute as its body', () => {
    expect(
      spoilerSafeText(
        html('<code>data-mx-spoiler</code>', '`data-mx-spoiler`'),
      ),
    ).toBe('`data-mx-spoiler`');
  });

  it('takes the words of its label from the caller', () => {
    const label = spoilerLabelOf((key, params) =>
      [key, params?.['reason']].filter(Boolean).join('|'),
    );
    expect(
      spoilerSafeText(
        html(
          '<span data-mx-spoiler>a</span> <span data-mx-spoiler="why">b</span>',
        ),
        label,
      ),
    ).toBe('spoiler.label spoiler.labelReason|why');
  });

  it('strips the controls of a reason', () => {
    expect(ENGLISH_SPOILER_LABEL(null)).toBe('Spoiler');
    expect(
      spoilerSafeText(html('<span data-mx-spoiler="\u202eend  ing ">x</span>')),
    ).toBe('Spoiler: end ing');
  });
});
