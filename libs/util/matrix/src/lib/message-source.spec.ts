import { beforeAll, describe, expect, it } from 'vitest';
import { loadMarkdownRenderer, renderMarkdown } from './markdown-render';
import { pillMentions, textMessageContent } from './message-content';
import { isLeftAsTyped, renderEdit, unformattedText } from './message-source';
import { slashCommandContent } from './slash-commands';

const NONE = new Map<string, string>();
const ALICE = { userId: '@alice:hs', display: '@Alice' };

/** What the composer sends for `text`. */
function sent(text: string, mentions = [ALICE]): Record<string, unknown> {
  return (
    slashCommandContent(text, renderMarkdown, mentions) ??
    textMessageContent(text, renderMarkdown(text), mentions)
  );
}

function leftAsTyped(content: Record<string, unknown>): boolean {
  return isLeftAsTyped(unformattedText(content, pillMentions(content)));
}

describe('what a sent message was written as', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('reads back the members it mentions', () => {
    expect(pillMentions(sent('hi @Alice'))).toEqual([ALICE]);
    expect(pillMentions(sent('hi @Alice', []))).toEqual([]);
  });

  it('reads a percent-encoded pill', () => {
    expect(
      pillMentions({
        body: 'hi @Alice',
        formatted_body:
          'hi <a href="https://matrix.to/#/%40alice%3Ahs">@Alice</a>',
        'm.mentions': { user_ids: ['@alice:hs'] },
      }),
    ).toEqual([ALICE]);
  });

  it.each([
    '/plain **x**',
    '/plain "**x**" @Alice',
    '/shrug',
    '/shrug hi\n*a*',
  ])('knows %j was left as typed', (text) => {
    expect(leftAsTyped(sent(text))).toBe(true);
    expect(leftAsTyped(sent(text, []))).toBe(true);
  });

  it.each(['hello', 'hi @Alice', '**x**', '**x** @Alice', '/me **x**'])(
    'reads %j as markdown',
    (text) => {
      expect(leftAsTyped(sent(text))).toBe(false);
    },
  );

  it('leaves the quote of a reply out', () => {
    const reply = (html: string) => ({
      body: '> <@bob:hs> a *b*\n\n**x**',
      formatted_body: `<mx-reply><blockquote>a *b*</blockquote></mx-reply>${html}`,
    });
    expect(leftAsTyped(reply('**x**'))).toBe(true);
    expect(leftAsTyped(reply('<strong>x</strong>'))).toBe(false);
  });

  it('does not take the markdown characters of a name for text left as typed', () => {
    const mash = { userId: '@mash:hs', display: '@M*A*S*H' };
    const reply = {
      body: '@M*A*S*H hi',
      formatted_body: '<a href="https://matrix.to/#/@mash:hs">@M*A*S*H</a> hi',
      'm.mentions': { user_ids: ['@mash:hs'] },
    };
    expect(renderEdit('@M*A*S*H **y**', reply, NONE, [mash]).html).toBe(
      '<p>@M*A*S*H <strong>y</strong></p>\n',
    );
  });

  it('renders an edit as its message was', () => {
    expect(renderEdit('**y**', sent('/plain **x**'), NONE, [])).toEqual({
      formatted: false,
      html: '**y**',
    });
    expect(renderEdit('**y**', sent('x'), NONE, []).html).toContain(
      '<strong>y</strong>',
    );
  });
});
