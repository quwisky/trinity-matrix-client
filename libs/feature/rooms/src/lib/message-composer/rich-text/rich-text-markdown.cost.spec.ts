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
      `__bold__ ${'and plain words '.repeat(3)}\n\n`.repeat(330),
    ],
    ['very many short paragraphs', '__a__\n\n'.repeat(2_800)],
  ])('stays bounded for %s', { timeout: 60_000 }, (_name, text) => {
    const doc = parseMarkdown(text);

    expect(engine.characters).toBeLessThan(MAX_CHARACTERS);
    expect(serializeMarkdown(doc)).toBe(text);
  });

  it('still sends an edited block with many backslashes as it is shown', () => {
    const text = '\\*a\\* '.repeat(400).trimEnd();
    const doc = parseMarkdown(text);

    const rewritten = serializeMarkdown(doc, doc.child(0));

    expect(doc.child(0).type.name).toBe('paragraph');
    expect(renderMarkdown(rewritten).html).toBe(renderMarkdown(text).html);
  });
});
