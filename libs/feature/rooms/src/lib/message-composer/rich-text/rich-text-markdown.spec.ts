import { beforeAll, describe, expect, it } from 'vitest';
import { loadMarkdownRenderer, renderMarkdown } from '@trinity/util/matrix';
import { parseMarkdown, serializeMarkdown } from './rich-text-markdown';
import { richTextSchema as schema } from './rich-text-schema';

/**
 * Everything Trinity sends today, as the markdown the composer holds.
 *
 * `rich`: every block is editable formatting. `literal`: at least one block is shown as its
 * markdown source, because rich mode cannot represent it or cannot write it back unchanged.
 */
const TABLE: readonly (readonly [
  name: string,
  kind: 'rich' | 'literal',
  markdown: string,
])[] = [
  ['plain text', 'rich', 'hello world'],
  ['line breaks', 'rich', 'one\ntwo\nthree'],
  ['paragraphs', 'rich', 'one\n\ntwo'],
  ['extra blank lines and trailing newline', 'rich', '\n\none\n\n\n\ntwo\n'],
  ['bold, both markers', 'rich', '**bold** and __bold__'],
  ['italic, both markers', 'rich', '*it* and _it_'],
  ['strikethrough', 'rich', '~~gone~~'],
  ['nested marks', 'rich', '**bold *both* ~~three~~**'],
  ['inline code', 'rich', 'run `pnpm i` now'],
  ['inline code holding backticks', 'rich', 'a `` x ` y `` b'],
  ['fenced code block', 'rich', '```ts\nconst a = 1;\n\n  indented\n```'],
  ['fenced code block holding a fence', 'rich', '````\n```\nx\n```\n````'],
  ['indented code block', 'rich', 'text\n\n    code'],
  ['code block with tabs', 'rich', '```\n\tif (x) {\n\t}\n```'],
  ['quote', 'rich', '> quoted\n> second line'],
  ['quote then reply', 'rich', '> quoted\n\nreply'],
  ['nested quote', 'rich', '> outer\n> > inner'],
  ['bullet list', 'rich', '- one\n- two'],
  ['bullet list, other markers', 'rich', '* one\n* two\n\n+ three'],
  ['ordered list', 'rich', '1. one\n2. two'],
  ['ordered list from 5', 'rich', '5. five\n6. six'],
  ['nested lists', 'rich', '- one\n  - inner\n    1. deep\n- two'],
  ['loose list', 'rich', '- one\n\n- two'],
  ['list straight after text', 'rich', 'shopping:\n- milk\n- eggs'],
  [
    'formatting inside a list',
    'rich',
    '- **bold** and `code`\n- [link](https://example.org)',
  ],
  ['link', 'rich', 'see [the docs](https://example.org/a_b) now'],
  ['link with a title', 'rich', '[docs](https://example.org "Title")'],
  ['bare address', 'rich', 'see https://example.org/a_b?c=1 now'],
  ['angle address', 'rich', '<https://example.org>'],
  ['mention text', 'rich', 'hi @Alice Smith and @bob_the_builder'],
  ['room mention', 'rich', '@room standup'],
  ['custom emoji shortcode', 'rich', 'nice :party_parrot: :+1:'],
  ['spoiler command', 'rich', '/spoiler the butler did it'],
  ['other commands', 'rich', '/me waves\n\n/shrug'],
  ['spoiler bars as text', 'rich', '||not a spoiler in markdown||'],
  ['maths as text', 'rich', 'energy $E = mc^2$ and $x_1$'],
  ['escaped markers', 'rich', '\\*not italic\\* and 2 \\* 3'],
  ['emoji', 'rich', 'done 🎉👍🏽'],
  ['heading', 'literal', '# Title\n\nbody'],
  ['table', 'literal', '| a | b |\n|---|---|\n| 1 | 2 |'],
  ['task list', 'literal', '- [ ] todo\n- [x] done'],
  ['horizontal rule', 'literal', 'above\n\n---\n\nbelow'],
  ['image', 'literal', '![alt](mxc://example.org/abc)'],
  ['inline HTML', 'literal', 'a <b>bold</b> tag'],
  [
    'HTML block',
    'literal',
    '<details>\n<summary>s</summary>\nbody\n</details>',
  ],
  ['reference link', 'literal', '[docs][1]\n\n[1]: https://example.org'],
  ['unsafe link', 'literal', '[x](javascript:alert(1))'],
  ['maths holding emphasis markers', 'rich', '$a*b*c$'],
  ['whitespace-only line', 'rich', 'one\n   \ntwo'],
  ['windows line endings', 'literal', 'one\r\ntwo'],
];

const hasLiteral = (markdown: string) => {
  let literal = false;
  parseMarkdown(markdown).forEach((node) => {
    literal ||= node.type.name === 'raw_block';
  });
  return literal;
};

describe('rich text markdown round trip', () => {
  beforeAll(() => loadMarkdownRenderer());

  it.each(TABLE)('%s: reads and writes back unchanged', (_n, _k, markdown) => {
    expect(serializeMarkdown(parseMarkdown(markdown))).toBe(markdown);
  });

  it.each(TABLE)('%s: is %s', (_name, kind, markdown) => {
    expect(hasLiteral(markdown)).toBe(kind === 'literal');
  });

  it.each(TABLE)(
    '%s: rewriting any one block leaves the message rendering the same',
    (_name, _kind, markdown) => {
      const doc = parseMarkdown(markdown);
      doc.forEach((node) => {
        expect(renderMarkdown(serializeMarkdown(doc, node)).html).toBe(
          renderMarkdown(markdown).html,
        );
      });
    },
  );

  it('an empty message is an empty paragraph', () => {
    expect(parseMarkdown('').childCount).toBe(1);
    expect(serializeMarkdown(parseMarkdown(''))).toBe('');
  });

  it('keeps every untouched block byte for byte when another is edited', () => {
    const markdown =
      '__keep__ this\n\n\n# and this\n\n* and\n* this\n\nedit me';
    const doc = parseMarkdown(markdown);
    const edited = doc.replace(
      doc.content.size - 1,
      doc.content.size - 1,
      schema
        .node('doc', null, [
          schema.node(
            'paragraph',
            null,
            schema.text('x', [schema.mark('strong')]),
          ),
        ])
        .slice(1, 2),
    );
    expect(serializeMarkdown(edited)).toBe(
      '__keep__ this\n\n\n# and this\n\n* and\n* this\n\nedit me**x**',
    );
  });

  it('writes typed markdown characters as the text they are', () => {
    const typed = (text: string) =>
      serializeMarkdown(
        schema.node('doc', null, [
          schema.node('paragraph', null, schema.text(text)),
        ]),
      );
    expect(typed('*not* [a] <b>')).toBe('\\*not\\* \\[a\\] \\<b>');
    expect(typed('# not a heading')).toBe('\\# not a heading');
    expect(typed('1. not a list')).toBe('1\\. not a list');
    // What stays syntax: a mention, a shortcode and a bare address keep working.
    expect(typed('@bob_the_builder :party_parrot: https://x.org/a_b')).toBe(
      '@bob_the_builder :party_parrot: https://x.org/a_b',
    );
  });

  it('writes new formatting as markdown', () => {
    const p = (...content: Parameters<typeof schema.text>[]) =>
      schema.node(
        'paragraph',
        null,
        content.map((c) => schema.text(...c)),
      );
    const item = (text: string, ...more: ReturnType<typeof p>[]) =>
      schema.node('list_item', null, [p([text]), ...more]);
    const doc = schema.node('doc', null, [
      p(
        ['bold', [schema.mark('strong')]],
        [' '],
        ['gone', [schema.mark('strike')]],
      ),
      schema.node('bullet_list', null, [
        item('one', schema.node('ordered_list', null, [item('deep')])),
        item('two'),
      ]),
      schema.node('blockquote', null, [p(['quoted'])]),
      schema.node('code_block', null, schema.text('a\nb')),
      schema.node('paragraph', null, [
        schema.text('line'),
        schema.node('hard_break'),
        schema.text('next'),
      ]),
    ]);
    expect(serializeMarkdown(doc)).toBe(
      '**bold** ~~gone~~\n\n- one\n  1. deep\n- two\n\n> quoted\n\n```\na\nb\n```\n\nline\nnext',
    );
  });
});
