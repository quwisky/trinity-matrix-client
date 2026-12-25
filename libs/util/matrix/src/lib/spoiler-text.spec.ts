import { describe, expect, it } from 'vitest';
import {
  ENGLISH_SPOILER_LABEL,
  hasSpoiler,
  spoilerLabelOf,
  spoilerSafeText,
} from './spoiler-text';

const html = (formatted_body: string, body = 'the butler did it') => ({
  body,
  format: 'org.matrix.custom.html',
  formatted_body,
});

/** The content of an edit event: its own text for older clients, and the new content. */
const edit = (
  own: Record<string, unknown>,
  newContent: Record<string, unknown>,
) => ({
  ...own,
  'm.new_content': newContent,
  'm.relates_to': { rel_type: 'm.replace', event_id: '$original' },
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
      spoilerSafeText(
        edit(
          { body: '* who? the butler did it' },
          html('who? <SPAN DATA-MX-SPOILER>the butler did it</SPAN>'),
        ),
      ),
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

  it('breaks before a block that is a spoiler, ends no line with a space and reads a summary apart', () => {
    expect(
      spoilerSafeText(html('before<div data-mx-spoiler>x</div>after')),
    ).toBe('before\nSpoiler\nafter');
    expect(
      spoilerSafeText(
        html(
          '<table><tr><td>a</td><td>b</td></tr><tr><td data-mx-spoiler>c</td></tr></table>',
        ),
      ),
    ).toBe('a b\nSpoiler');
    expect(
      spoilerSafeText(
        html(
          '<details><summary>s</summary><span data-mx-spoiler>x</span></details>',
        ),
      ),
    ).toBe('s Spoiler');
  });

  it('cleans and cuts the name of a custom emoji like a reason', () => {
    expect(
      spoilerSafeText(
        html(
          `<img data-mx-emoticon alt="\u202e:a${'b'.repeat(200)}" src="mxc://hs/a"><span data-mx-spoiler>x</span>`,
        ),
      ),
    ).toBe(`:a${'b'.repeat(78)}Spoiler`);
  });

  it('strips the reply quote from the new text of an edit event with no spoiler', () => {
    expect(
      spoilerSafeText(
        edit(
          { body: '* > <@alice:hs> the butler did it\n\nfixed' },
          { body: '> <@alice:hs> the butler did it\n\nfixed' },
        ),
      ),
    ).toBe('fixed');
  });

  it('reads an edit event with a spoiler from its new content, without the edit marker', () => {
    expect(
      spoilerSafeText(
        edit(
          html(
            '* who? <span data-mx-spoiler>the butler did it</span>',
            '* who? the butler did it',
          ),
          html(
            'who? <span data-mx-spoiler>the butler did it</span>',
            'who? the butler did it',
          ),
        ),
      ),
    ).toBe('who? Spoiler');
  });

  it('hides the spoiler of an edit event whose own text only writes about the attribute', () => {
    expect(
      spoilerSafeText(
        edit(
          html('* <code>data-mx-spoiler</code>', '* the butler did it'),
          html('<span data-mx-spoiler>the butler did it</span>'),
        ),
      ),
    ).toBe('Spoiler');
  });

  it('shows the label alone for an edit event that marks a spoiler only in its own text', () => {
    expect(
      spoilerSafeText(
        edit(
          html(
            '* <span data-mx-spoiler>the butler did it</span>',
            '* the butler did it',
          ),
          { body: 'the butler did it' },
        ),
      ),
    ).toBe('Spoiler');
  });

  it('ignores the new content of an event that is not an edit', () => {
    expect(
      spoilerSafeText({
        body: 'hello',
        'm.new_content': html('<span data-mx-spoiler>the butler did it</span>'),
        'm.relates_to': { rel_type: 'm.thread', event_id: '$root' },
      }),
    ).toBe('hello');
  });

  it('reads new content that is no object as the event’s own text', () => {
    for (const newContent of ['fixed', [{ body: 'fixed' }], null]) {
      expect(
        spoilerSafeText({
          body: '* hello',
          'm.new_content': newContent,
          'm.relates_to': { rel_type: 'm.replace', event_id: '$original' },
        }),
      ).toBe('* hello');
    }
  });

  it('reads an edit event whose content names no relation from its new content', () => {
    expect(
      spoilerSafeText({ body: '* fixed', 'm.new_content': { body: 'fixed' } }),
    ).toBe('fixed');
    const hidden = {
      body: '* the butler did it',
      'm.new_content': html('<span data-mx-spoiler>the butler did it</span>'),
    };
    expect(spoilerSafeText(hidden)).toBe('Spoiler');
    expect(hasSpoiler(hidden)).toBe(true);
  });

  it('shows the label alone for an edit event whose new content only writes about the attribute its own text marks', () => {
    expect(
      spoilerSafeText(
        edit(
          html(
            '* <span data-mx-spoiler>the butler did it</span>',
            '* the butler did it',
          ),
          html('<code>data-mx-spoiler</code> the butler did it'),
        ),
      ),
    ).toBe('Spoiler');
  });

  it('leaves the reply quote out of an edit event with a spoiler', () => {
    expect(
      spoilerSafeText(
        edit(
          { body: '* > <@alice:hs> who?\n\nthe butler did it' },
          html(
            '<mx-reply><blockquote>who?</blockquote></mx-reply><span data-mx-spoiler>the butler did it</span>',
            '> <@alice:hs> who?\n\nthe butler did it',
          ),
        ),
      ),
    ).toBe('Spoiler');
  });

  it('reads an edit event with no spoiler as its new text', () => {
    expect(
      spoilerSafeText(
        edit(html('* <b>fixed</b>', '* fixed'), html('<b>fixed</b>', 'fixed')),
      ),
    ).toBe('fixed');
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

describe('hasSpoiler', () => {
  it('holds for an edit event with a spoiler in its own text or in its new content', () => {
    const hidden = html('<span data-mx-spoiler>the butler did it</span>');
    const plain = { body: 'the butler did it' };
    expect(hasSpoiler(edit(hidden, plain))).toBe(true);
    expect(hasSpoiler(edit(plain, hidden))).toBe(true);
    expect(hasSpoiler(edit(plain, plain))).toBe(false);
  });
});
