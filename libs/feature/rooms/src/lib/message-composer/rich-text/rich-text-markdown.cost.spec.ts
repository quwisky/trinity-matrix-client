import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMarkdownRenderer, renderMarkdown } from '@trinity/util/matrix';
import { parseMarkdown, serializeMarkdown } from './rich-text-markdown';

// Characters handed to the markdown engine: what reading a message costs, on any machine.
const engine = vi.hoisted(() => ({ characters: 0 }));
vi.mock('@trinity/util/matrix', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@trinity/util/matrix')>();
  return {
    ...actual,
    lexMarkdown: (text: string) => {
      engine.characters += text.length;
      return actual.lexMarkdown(text);
    },
    renderMarkdown: (text: string) => {
      engine.characters += text.length;
      return actual.renderMarkdown(text);
    },
  };
});

const MAX_CHARACTERS = 4_000_000;

describe('the cost of reading a long message', () => {
  beforeAll(() => loadMarkdownRenderer());
  beforeEach(() => (engine.characters = 0));

  it.each([
    ['a quote whose every line needs a backslash', '> \\# a\n'.repeat(2_800)],
    ['a quote of one line full of them', `> ${'\\*a\\* '.repeat(3_300)}`],
    ['a paragraph full of them', '\\*a\\* '.repeat(3_300)],
    [
      'many formatted paragraphs',
      `__bold__ ${'and plain words '.repeat(4)}\n\n`.repeat(250),
    ],
  ])('stays bounded for %s', { timeout: 60_000 }, (_name, text) => {
    const doc = parseMarkdown(text);

    expect(engine.characters).toBeLessThan(MAX_CHARACTERS);
    expect(serializeMarkdown(doc)).toBe(text);
  });

  it.each([
    ['**a.**b ', 2_400],
    ['***a.***b ', 1_900],
    ['__a.__b \\* ', 1_700],
    ['~~a~b ', 3_000],
    ['\\*\\*a.\\*\\*b ', 1_500],
  ])(
    'shows a message full of %j as its source, unread',
    (formatting, times) => {
      const text = `> ${formatting.repeat(times)}`;
      const doc = parseMarkdown(text);

      expect(engine.characters).toBe(0);
      expect(doc.childCount).toBe(1);
      expect(doc.child(0).type.name).toBe('raw_block');
      expect(serializeMarkdown(doc)).toBe(text);
    },
  );

  it.each([
    ['200 bold and italic words', '**bold** and _it_, '.repeat(100)],
    ['a thousand snake_case names', 'some_snake_case_name '.repeat(900)],
    ['a long bulleted list', '* item\n'.repeat(400)],
  ])('keeps %s editable', (_name, text) => {
    expect(parseMarkdown(text.trimEnd()).child(0).type.name).not.toBe(
      'raw_block',
    );
  });

  it('shows a message with very many paragraphs as one literal block', () => {
    const text = 'a\n\n'.repeat(600);
    const doc = parseMarkdown(text);

    expect(doc.childCount).toBe(1);
    expect(doc.child(0).type.name).toBe('raw_block');
    expect(serializeMarkdown(doc)).toBe(text);
  });

  it(
    'reads many lines that open a bracket quickly',
    { timeout: 90_000 },
    () => {
      const text = `${'[ a\n'.repeat(9)}\n`.repeat(490);
      const start = performance.now();

      parseMarkdown(text);

      expect(performance.now() - start).toBeLessThan(8_000);
    },
  );

  it.each([
    ['>', 900],
    ['>', 6_000],
    ['1. ', 900],
    ['1. ', 6_000],
  ])(
    'shows %j nested %i times as its source, which the editor can draw',
    (marker, levels) => {
      const text = `${marker.repeat(levels)}a`;
      const doc = parseMarkdown(text);

      expect(doc.child(0).type.name).toBe('raw_block');
      expect(serializeMarkdown(doc)).toBe(text);
    },
  );

  it('keeps a quote ten levels deep editable', () => {
    expect(parseMarkdown(`${'> '.repeat(10)}a`).child(0).type.name).toBe(
      'blockquote',
    );
  });

  it('still sends an edited block with many backslashes as it is shown', () => {
    const text = '\\*a\\* '.repeat(200).trimEnd();
    const doc = parseMarkdown(text);

    const rewritten = serializeMarkdown(doc, doc.child(0));

    expect(doc.child(0).type.name).toBe('paragraph');
    expect(renderMarkdown(rewritten).html).toBe(renderMarkdown(text).html);
  });
});
