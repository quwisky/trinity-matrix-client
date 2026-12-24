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

const text = (value: string, ...marks: string[]) =>
  schema.text(
    value,
    marks.map((name) => schema.mark(name)),
  );
const br = () => schema.node('hard_break');
const para = (...content: (string | ReturnType<typeof text>)[]) =>
  schema.node(
    'paragraph',
    null,
    content.map((part) => (typeof part === 'string' ? text(part) : part)),
  );

/**
 * What someone types in the rich editor, the markdown it is stored as, and the HTML the send
 * path renders from that: the message must read as the editor showed it.
 */
const TYPED: readonly (readonly [
  name: string,
  typed: ReturnType<typeof para>,
  markdown: string,
  html: string,
])[] = [
  [
    'address with underscore and brackets',
    para('see https://en.wikipedia.org/wiki/Foo_(bar) now'),
    'see https://en.wikipedia.org/wiki/Foo_(bar) now',
    '<p>see <a href="https://en.wikipedia.org/wiki/Foo_(bar)">https://en.wikipedia.org/wiki/Foo_(bar)</a> now</p>',
  ],
  [
    'address with other syntax characters',
    para('https://x.org/~user/[1]*a*'),
    'https://x.org/~user/[1]*a*',
    '<p><a href="https://x.org/~user/%5B1%5D*a">https://x.org/~user/[1]*a</a>*</p>',
  ],
  [
    'address beside real syntax',
    para('*x* https://x.org/a_b_c and __y__'),
    '\\*x* https://x.org/a_b_c and \\_\\_y__',
    '<p>*x* <a href="https://x.org/a_b_c">https://x.org/a_b_c</a> and __y__</p>',
  ],
  ['dunder name', para('__init__'), '\\_\\_init__', '<p>__init__</p>'],
  [
    'snake case',
    para('snake_case_name and _private'),
    'snake_case_name and _private',
    '<p>snake_case_name and _private</p>',
  ],
  [
    'number with a bracket at a line start',
    para('1) first thing'),
    '1\\) first thing',
    '<p>1) first thing</p>',
  ],
  [
    'number with a dot at a line start',
    para('1. not a list'),
    '1\\. not a list',
    '<p>1. not a list</p>',
  ],
  [
    'four spaces at a line start',
    para('    return 1'),
    'return 1',
    '<p>return 1</p>',
  ],
  [
    'pasted indented code',
    para('def f():', br(), '    return 1'),
    'def f():\nreturn 1',
    '<p>def f():<br>return 1</p>',
  ],
  ['tab at a line start', para('\tindented'), 'indented', '<p>indented</p>'],
  ['arithmetic', para('2 * 3'), '2 * 3', '<p>2 * 3</p>'],
  ['square brackets', para('[sic]'), '[sic]', '<p>[sic]</p>'],
  ['tilde', para('~5 min'), '~5 min', '<p>~5 min</p>'],
  ['negative number', para('-1'), '-1', '<p>-1</p>'],
  ['windows path', para('C:\\dir'), 'C:\\dir', '<p>C:\\dir</p>'],
  [
    'entities',
    para('AT&amp;T &copy;'),
    'AT\\&amp;T \\&copy;',
    '<p>AT&amp;amp;T &amp;copy;</p>',
  ],
  ['ampersand', para('AT&T & co'), 'AT&T & co', '<p>AT&amp;T &amp; co</p>'],
  [
    'emphasis characters',
    para('*not* [a](b) <b> `c`'),
    '\\*not* \\[a](b) \\<b> \\`c`',
    '<p>*not* [a](b) &lt;b&gt; `c`</p>',
  ],
  [
    'heading and quote characters',
    para('# not a heading', br(), '> not a quote', br(), '- not a list'),
    '\\# not a heading\n\\> not a quote\n\\- not a list',
    '<p># not a heading<br>&gt; not a quote<br>- not a list</p>',
  ],
  [
    'line under text',
    para('title', br(), '==='),
    'title\n\\===',
    '<p>title<br>===</p>',
  ],
  [
    'table characters',
    para('a | b', br(), '--- | ---'),
    'a \\| b\n--- | ---',
    '<p>a | b<br>--- | ---</p>',
  ],
  [
    'mention, shortcode and maths',
    para('@bob_the_builder :party_parrot: $x_1$'),
    '@bob_the_builder :party_parrot: $x_1$',
    '<p>@bob_the_builder :party_parrot: $x_1$</p>',
  ],
  ['line break', para('a', br(), 'b'), 'a\nb', '<p>a<br>b</p>'],
  [
    'two line breaks',
    para('a', br(), br(), 'b'),
    'a\n\\\nb',
    '<p>a<br><br>b</p>',
  ],
  [
    'breaks and spaces at the edges',
    para(br(), '  a  ', br(), ' b ', br()),
    'a\nb',
    '<p>a<br>b</p>',
  ],
  [
    'bold',
    para(text('bold', 'strong'), ' and ', text('it', 'em')),
    '**bold** and *it*',
    '<p><strong>bold</strong> and <em>it</em></p>',
  ],
  [
    'bold holding syntax characters',
    para(text('a*b', 'strong')),
    '**a*b**',
    '<p><strong>a*b</strong></p>',
  ],
  [
    'bold ending in punctuation before a word',
    para(text('note:', 'strong'), 'this'),
    '**note:** this',
    '<p><strong>note:</strong> this</p>',
  ],
  [
    'code holding syntax characters',
    para(text('*x* __y__', 'code')),
    '`*x* __y__`',
    '<p><code>*x* __y__</code></p>',
  ],
];

describe('typed rich text', () => {
  beforeAll(() => loadMarkdownRenderer());

  it.each(TYPED)('%s', (_name, typed, markdown, html) => {
    const written = serializeMarkdown(schema.node('doc', null, [typed]));
    expect(written).toBe(markdown);
    expect(renderMarkdown(written).html.trimEnd()).toBe(html);
  });
});

describe('a message sent as typed', () => {
  beforeAll(() => loadMarkdownRenderer());
  const literal = (message: string) => message.startsWith('/plain ');

  it('is written without backslashes', () => {
    const doc = schema.node('doc', null, [para('/plain *literally* [x]')]);
    expect(serializeMarkdown(doc)).toBe('/plain \\*literally* [x]');
    expect(serializeMarkdown(doc, undefined, literal)).toBe(
      '/plain *literally* [x]',
    );
  });

  it('is read as its source, so editing it cannot drop what looks like formatting', () => {
    const doc = parseMarkdown('/plain *literally*', literal);
    expect(doc.firstChild?.type.name).toBe('raw_block');
    expect(doc.textContent).toBe('/plain *literally*');
  });
});

describe('entities', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('are read as the characters the message shows', () => {
    expect(parseMarkdown('AT&amp;T &copy; &foo;').textContent).toBe(
      'AT&T © &foo;',
    );
  });
});
