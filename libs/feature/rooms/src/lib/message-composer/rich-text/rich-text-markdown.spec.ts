import {
  DOMParser as PMDOMParser,
  type Node as PMNode,
} from 'prosemirror-model';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  lexMarkdown,
  lexMarkdownInline,
  loadMarkdownRenderer,
  renderMarkdown,
} from '@trinity/util/matrix';
import {
  parseMarkdown,
  serializeMarkdown,
  writesAsShown,
} from './rich-text-markdown';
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
const br = (...marks: string[]) =>
  schema.node(
    'hard_break',
    null,
    undefined,
    marks.map((name) => schema.mark(name)),
  );
const para = (...content: (string | PMNode)[]) =>
  schema.node(
    'paragraph',
    null,
    content.map((part) => (typeof part === 'string' ? text(part) : part)),
  );
const item = (...content: PMNode[]) => schema.node('list_item', null, content);
const list = (...items: PMNode[]) => schema.node('bullet_list', null, items);

/**
 * What someone types in the rich editor, the markdown it is stored as, and the HTML the send
 * path renders from that: the message must read as the editor showed it.
 */
const TYPED: readonly (readonly [
  name: string,
  typed: readonly PMNode[],
  markdown: string,
  html: string,
  /** Only for a row that cannot be sent exactly as shown: how what is sent differs. */
  known?: string,
])[] = [
  [
    'address with underscore and brackets',
    [para('see https://en.wikipedia.org/wiki/Foo_(bar) now')],
    'see https://en.wikipedia.org/wiki/Foo_(bar) now',
    '<p>see <a href="https://en.wikipedia.org/wiki/Foo_(bar)">https://en.wikipedia.org/wiki/Foo_(bar)</a> now</p>',
  ],
  [
    'address with other syntax characters',
    [para('https://x.org/~user/[1]*a*')],
    'https://x.org/~user/[1]*a*',
    '<p><a href="https://x.org/~user/%5B1%5D*a">https://x.org/~user/[1]*a</a>*</p>',
  ],
  [
    'address beside real syntax',
    [para('*x* https://x.org/a_b_c and __y__')],
    '\\*x* https://x.org/a_b_c and \\_\\_y__',
    '<p>*x* <a href="https://x.org/a_b_c">https://x.org/a_b_c</a> and __y__</p>',
  ],
  [
    'address with a query',
    [para(text('hello ', 'strong'), 'see https://x.org/a_b_c?x=1&y=2')],
    '**hello** see https://x.org/a_b_c?x=1&y=2',
    '<p><strong>hello</strong> see <a href="https://x.org/a_b_c?x=1&amp;y=2">https://x.org/a_b_c?x=1&amp;y=2</a></p>',
  ],
  ['dunder name', [para('__init__')], '\\_\\_init__', '<p>__init__</p>'],
  [
    'snake case',
    [para('snake_case_name and _private')],
    'snake_case_name and _private',
    '<p>snake_case_name and _private</p>',
  ],
  [
    'number with a bracket at a line start',
    [para('1) first thing')],
    '1\\) first thing',
    '<p>1) first thing</p>',
  ],
  [
    'number with a dot at a line start',
    [para('1. not a list')],
    '1\\. not a list',
    '<p>1. not a list</p>',
  ],
  [
    'four spaces at a line start',
    [para('    return 1')],
    'return 1',
    '<p>return 1</p>',
  ],
  [
    'pasted indented code',
    [para('def f():', br(), '    return 1')],
    'def f():\nreturn 1',
    '<p>def f():<br>return 1</p>',
  ],
  ['tab at a line start', [para('\tindented')], 'indented', '<p>indented</p>'],
  ['arithmetic', [para('2 * 3')], '2 * 3', '<p>2 * 3</p>'],
  ['square brackets', [para('[sic]')], '[sic]', '<p>[sic]</p>'],
  ['tilde', [para('~5 min')], '~5 min', '<p>~5 min</p>'],
  ['negative number', [para('-1')], '-1', '<p>-1</p>'],
  ['windows path', [para('C:\\dir')], 'C:\\dir', '<p>C:\\dir</p>'],
  [
    'entities',
    [para('AT&amp;T &copy;')],
    'AT\\&amp;T \\&copy;',
    '<p>AT&amp;amp;T &amp;copy;</p>',
  ],
  ['ampersand', [para('AT&T & co')], 'AT&T & co', '<p>AT&amp;T &amp; co</p>'],
  [
    'emphasis characters',
    [para('*not* [a](b) <b> `c`')],
    '\\*not* \\[a](b) \\<b> \\`c`',
    '<p>*not* [a](b) &lt;b&gt; `c`</p>',
  ],
  [
    'heading and quote characters',
    [para('# not a heading', br(), '> not a quote', br(), '- not a list')],
    '\\# not a heading\n\\> not a quote\n\\- not a list',
    '<p># not a heading<br>&gt; not a quote<br>- not a list</p>',
  ],
  [
    'line under text',
    [para('title', br(), '===')],
    'title\n\\===',
    '<p>title<br>===</p>',
  ],
  [
    'table characters',
    [para('a | b', br(), '--- | ---')],
    'a \\| b\n--- | ---',
    '<p>a | b<br>--- | ---</p>',
  ],
  [
    'mention, shortcode and maths',
    [para('@bob_the_builder :party_parrot: $x_1$')],
    '@bob_the_builder :party_parrot: $x_1$',
    '<p>@bob_the_builder :party_parrot: $x_1$</p>',
  ],
  ['line break', [para('a', br(), 'b')], 'a\nb', '<p>a<br>b</p>'],
  [
    'two line breaks',
    [para('a', br(), br(), 'b')],
    'a\n\\\nb',
    '<p>a<br><br>b</p>',
  ],
  [
    'breaks and spaces at the edges',
    [para(br(), '  a  ', br(), ' b ', br())],
    'a\nb',
    '<p>a<br>b</p>',
  ],
  [
    'bold and italic',
    [para(text('bold', 'strong'), ' and ', text('it', 'em'))],
    '**bold** and *it*',
    '<p><strong>bold</strong> and <em>it</em></p>',
  ],
  [
    'bold holding syntax characters',
    [para(text('a*b', 'strong'))],
    '**a*b**',
    '<p><strong>a*b</strong></p>',
  ],
  [
    'code holding syntax characters',
    [para(text('*x* __y__', 'code'))],
    '`*x* __y__`',
    '<p><code>*x* __y__</code></p>',
  ],
  [
    'bold ending in a space, then an address',
    [para(text('word ', 'strong'), 'rest https://x.org/a_b 2 * 3')],
    '**word** rest https://x.org/a_b 2 * 3',
    '<p><strong>word</strong> rest <a href="https://x.org/a_b">https://x.org/a_b</a> 2 * 3</p>',
  ],
  [
    'bold across a line break, then an address',
    [
      para(
        text('a', 'strong'),
        br('strong'),
        text('b', 'strong'),
        ' https://x.org/a_b',
      ),
    ],
    '**a**\n**b** https://x.org/a_b',
    '<p><strong>a</strong><br><strong>b</strong> <a href="https://x.org/a_b">https://x.org/a_b</a></p>',
  ],
  [
    'everything bold across a line break',
    [
      para(
        text('a', 'strong'),
        br('strong'),
        text('b https://x.org/a_b', 'strong'),
      ),
    ],
    '**a**\n**b https://x.org/a_b**',
    '<p><strong>a</strong><br><strong>b <a href="https://x.org/a_b">https://x.org/a_b</a></strong></p>',
  ],
  [
    'bold on only a space',
    [para('a', text(' ', 'strong'), 'b_c *d*')],
    'a b_c \\*d*',
    '<p>a b_c *d*</p>',
  ],
  [
    'strikethrough and code across a line break',
    [
      para(
        text('a', 'strike'),
        br('strike'),
        text('b', 'strike'),
        ' ',
        text('c', 'code'),
        br('code'),
        text('d', 'code'),
      ),
    ],
    '~~a~~\n~~b~~ `c`\n`d`',
    '<p><del>a</del><br><del>b</del> <code>c</code><br><code>d</code></p>',
  ],
  [
    'italic starting with a space inside bold',
    [
      para(
        text('a', 'strong'),
        text(' b ', 'strong', 'em'),
        text('c', 'strong'),
      ),
    ],
    '**a *b* c**',
    '<p><strong>a <em>b</em> c</strong></p>',
  ],
  [
    'bold ending in punctuation before a word',
    [para(text('note:', 'strong'), 'this 2 * 3 https://x.org/a_b')],
    '**note:** this 2 * 3 https://x.org/a_b',
    '<p><strong>note:</strong> this 2 * 3 <a href="https://x.org/a_b">https://x.org/a_b</a></p>',
    'no markdown puts the closing ** between punctuation and a letter; sent with a space after it',
  ],
  [
    'bold starting with punctuation after a word',
    [para('a', text('(b)', 'strong'), 'c')],
    'a **(b)** c',
    '<p>a <strong>(b)</strong> c</p>',
    'no markdown puts ** between a letter and punctuation; sent with spaces around it',
  ],
  [
    'code with spaces at its edges',
    [para('x', text(' a ', 'code'), 'y')],
    'x` a `y',
    '<p>x<code>a</code>y</p>',
    'markdown drops a space at each edge of inline code; sent without them',
  ],
  [
    'more than 48 syntax characters, one needing a backslash',
    [para('a-b '.repeat(60) + '*x* https://x.org/a_b')],
    'a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b \\*x* https://x.org/a_b',
    '<p>a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b a-b *x* <a href="https://x.org/a_b">https://x.org/a_b</a></p>',
  ],
  [
    'bullet list',
    [list(item(para('a_b *c*')), item(para('two'), list(item(para('deep')))))],
    '- a_b \\*c*\n- two\n  - deep',
    '<ul>\n<li>a_b *c*</li>\n<li>two<ul>\n<li>deep</li>\n</ul>\n</li>\n</ul>',
  ],
  [
    'numbered list',
    [
      schema.node('ordered_list', { order: 3 }, [
        item(para('1. x')),
        item(para('y')),
      ]),
    ],
    '3. 1\\. x\n4. y',
    '<ol start="3">\n<li>1. x</li>\n<li>y</li>\n</ol>',
  ],
  [
    'two bullet lists in a row',
    [list(item(para('a'))), list(item(para('b'))), list(item(para('c')))],
    '- a\n\n* b\n\n- c',
    '<ul>\n<li>a</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>\n<ul>\n<li>c</li>\n</ul>',
  ],
  [
    'quote',
    [
      schema.node('blockquote', null, [
        para('> a', br(), text('b ', 'strong'), 'c'),
        para('d'),
      ]),
    ],
    '> \\> a\n> **b** c\n>\n> d',
    '<blockquote>\n<p>&gt; a<br><strong>b</strong> c</p>\n<p>d</p>\n</blockquote>',
  ],
  [
    'code block',
    [schema.node('code_block', null, schema.text('*a*\n\n  b'))],
    '```\n*a*\n\n  b\n```',
    '<pre><code>*a*\n\n  b\n</code></pre>',
  ],
  [
    'two paragraphs',
    [para('*a* https://x.org/a_b'), para('# b')],
    '\\*a* https://x.org/a_b\n\n\\# b',
    '<p>*a* <a href="https://x.org/a_b">https://x.org/a_b</a></p>\n<p># b</p>',
  ],
  [
    'paragraph, list, paragraph',
    [para('shopping:'), list(item(para('milk'))), para('- not an item')],
    'shopping:\n\n- milk\n\n\\- not an item',
    '<p>shopping:</p>\n<ul>\n<li>milk</li>\n</ul>\n<p>- not an item</p>',
  ],
  [
    'command word alone, then a paragraph',
    [para('/plain'), para('*a*')],
    '/plain\n\n\\*a*',
    '<p>/plain</p>\n<p>*a*</p>',
  ],
  [
    'capitalised scheme',
    [para('Https://x.org/a_b is *the* one')],
    'Https://x.org/a_b is \\*the* one',
    '<p><a href="Https://x.org/a_b">Https://x.org/a_b</a> is *the* one</p>',
  ],
  [
    'ftp address',
    [para('get ftp://x.org/pub/my_file_v2.tar.gz (the *new* one)')],
    'get ftp://x.org/pub/my_file_v2.tar.gz (the \\*new* one)',
    '<p>get <a href="ftp://x.org/pub/my_file_v2.tar.gz">ftp://x.org/pub/my_file_v2.tar.gz</a> (the *new* one)</p>',
  ],
  [
    'www and mail addresses',
    [para('*see* www.x.org/a_b or mail first_last@x.org *now*')],
    '\\*see* www.x.org/a_b or mail first_last@x.org \\*now*',
    '<p>*see* <a href="http://www.x.org/a_b">www.x.org/a_b</a> or mail <a href="mailto:first_last@x.org">first_last@x.org</a> *now*</p>',
  ],
  [
    'capitalised scheme in a list',
    [list(item(para('Https://x.org/a_b is *the* one')))],
    '- Https://x.org/a_b is \\*the* one',
    '<ul>\n<li><a href="Https://x.org/a_b">Https://x.org/a_b</a> is *the* one</li>\n</ul>',
  ],
  [
    'capitalised scheme in a quote',
    [schema.node('blockquote', null, [para('see Http://x.org/a_b_c (*new*)')])],
    '> see Http://x.org/a_b_c (\\*new*)',
    '<blockquote>\n<p>see <a href="Http://x.org/a_b_c">Http://x.org/a_b_c</a> (*new*)</p>\n</blockquote>',
  ],
  [
    'italic on part of an address',
    [para('see https://x.org/path/', text('my_file_name', 'em'), '.txt ok')],
    'see https://x.org/path/my_file_name.txt ok',
    '<p>see <a href="https://x.org/path/my_file_name.txt">https://x.org/path/my_file_name.txt</a> ok</p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'italic on the end of an address',
    [para('https://x.org/', text('a_b', 'em'))],
    'https://x.org/a_b',
    '<p><a href="https://x.org/a_b">https://x.org/a_b</a></p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'bold on the middle of an address',
    [para('https://x.org/a', text('/b_c', 'strong'), '/d')],
    'https://x.org/a/b_c/d',
    '<p><a href="https://x.org/a/b_c/d">https://x.org/a/b_c/d</a></p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'strikethrough straight after an address',
    [para('https://x.org/a_b', text('old', 'strike'))],
    'https://x.org/a_bold',
    '<p><a href="https://x.org/a_bold">https://x.org/a_bold</a></p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'code on the end of an address',
    [para('https://x.org/a_b/', text('c_d', 'code'))],
    'https://x.org/a_b/c_d',
    '<p><a href="https://x.org/a_b/c_d">https://x.org/a_b/c_d</a></p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'an address as code',
    [para('run ', text('https://x.org/a_b', 'code'), ' *now*')],
    'run `https://x.org/a_b` \\*now*',
    '<p>run <code>https://x.org/a_b</code> *now*</p>',
  ],
  [
    'angle brackets around an address',
    [para('<https://x.org/a_b> *x*')],
    '<https\\://x.org/a_b> \\*x*',
    '<p>&lt;https://x.org/a_b&gt; *x*</p>',
  ],
  [
    'item with two paragraphs',
    [list(item(para('a'), para('b *c*')), item(para('d')))],
    '- a\n\n  b \\*c*\n\n- d',
    '<ul>\n<li><p>a</p>\n<p>b *c*</p>\n</li>\n<li><p>d</p>\n</li>\n</ul>',
  ],
  [
    'item with a code block',
    [list(item(para('a'), schema.node('code_block', null, schema.text('x'))))],
    '- a\n\n  ```\n  x\n  ```',
    '<ul>\n<li><p>a</p>\n<pre><code>x\n</code></pre>\n</li>\n</ul>',
  ],
  [
    'loose list with one item',
    [schema.node('bullet_list', { tight: false }, [item(para('a *b*'))])],
    '- a \\*b*',
    '<ul>\n<li>a *b*</li>\n</ul>',
  ],
  [
    'numbered list from zero',
    [
      schema.node('ordered_list', { order: 0 }, [
        item(para('a')),
        item(para('b')),
      ]),
    ],
    '0. a\n1. b',
    '<ol start="0">\n<li>a</li>\n<li>b</li>\n</ol>',
  ],
  [
    'footnote lines',
    [
      para('as shown in [1] and [2]'),
      para('[1]: https://en.wikipedia.org/wiki/Foo_bar'),
      para('[2]: https://x.org/plain'),
    ],
    'as shown in [1] and [2]\n\n\\[1]: https://en.wikipedia.org/wiki/Foo_bar\n\n\\[2]: https://x.org/plain',
    '<p>as shown in [1] and [2]</p>\n<p>[1]: <a href="https://en.wikipedia.org/wiki/Foo_bar">https://en.wikipedia.org/wiki/Foo_bar</a></p>\n<p>[2]: <a href="https://x.org/plain">https://x.org/plain</a></p>',
  ],
  [
    'footnote line in a list',
    [
      list(
        item(para('[1]: https://en.wikipedia.org/wiki/Foo_bar')),
        item(para('see [1]')),
      ),
    ],
    '- \\[1]: https://en.wikipedia.org/wiki/Foo_bar\n- see [1]',
    '<ul>\n<li>[1]: <a href="https://en.wikipedia.org/wiki/Foo_bar">https://en.wikipedia.org/wiki/Foo_bar</a></li>\n<li>see [1]</li>\n</ul>',
  ],
  [
    'star straight after an address',
    [para('Download https://x.org/a* and read __init__.py (*beta)')],
    'Download https://x.org/a* and read \\_\\_init__.py (*beta)',
    '<p>Download <a href="https://x.org/a">https://x.org/a</a>* and read __init__.py (*beta)</p>',
  ],
  [
    'stars around an address',
    [para('*https://x.org/a* is the one')],
    '\\*https://x.org/a* is the one',
    '<p>*<a href="https://x.org/a">https://x.org/a</a>* is the one</p>',
  ],
  [
    'double stars around text and an address',
    [para('**see https://x.org/a** and # 1 [x](y)')],
    '\\*\\*see https://x.org/a** and # 1 \\[x](y)',
    '<p>**see <a href="https://x.org/a">https://x.org/a</a>** and # 1 [x](y)</p>',
  ],
  [
    'backticks around an address',
    [para('`https://x.org/a` and 2 * 3 * 4 or _x_')],
    '\\`https\\://x.org/a` and 2 * 3 * 4 or \\_x_',
    '<p>`https://x.org/a` and 2 * 3 * 4 or _x_</p>',
  ],
  [
    'angle bracket straight after an address',
    [para('https://x.org/a<-- this, *not* that')],
    'https://x.org/a<-- this, \\*not* that',
    '<p><a href="https://x.org/a">https://x.org/a</a>&lt;-- this, *not* that</p>',
  ],
  [
    'syntax typed straight after an address',
    [para('see https://x.org/a_b*x* _y_')],
    'see https://x.org/a_b*x* \\_y_',
    '<p>see <a href="https://x.org/a_b*x">https://x.org/a_b*x</a>* _y_</p>',
  ],
  [
    'tag straight after an address',
    [para('https://x.org/a<b> and <i>x</i>')],
    'https://x.org/a<b\\> and \\<i>x\\</i>',
    '<p><a href="https://x.org/a">https://x.org/a</a>&lt;b&gt; and &lt;i&gt;x&lt;/i&gt;</p>',
  ],
  [
    'address after four spaces',
    [para('    https://x.org/a_b and *stars*')],
    'https://x.org/a_b and \\*stars*',
    '<p><a href="https://x.org/a_b">https://x.org/a_b</a> and *stars*</p>',
  ],
  [
    'typed markdown link',
    [para('[x](https://y.org) *a*')],
    '\\[x](https\\://y.org) \\*a*',
    '<p>[x](https://y.org) *a*</p>',
  ],
  [
    'link on part of an address',
    [
      para(
        'https://x.org/',
        schema.text('a_b', [schema.mark('link', { href: 'https://y.org' })]),
        ' *x*',
      ),
    ],
    'https://x.org/a_b \\*x*',
    '<p><a href="https://x.org/a_b">https://x.org/a_b</a> *x*</p>',
    'markdown cannot format part of a written-out address; the address is sent whole, without it',
  ],
  [
    'bold on only an emoji before a word',
    [para(text('🎉', 'strong'), 'x *y*')],
    '🎉x \\*y*',
    '<p>🎉x *y*</p>',
    'the engine does not read ** between an emoji and a letter; sent without the bold',
  ],
  [
    'bold ending in an emoji before a word, beside an address',
    [para(text('done 🎉', 'strong'), 'now https://x.org/a_b')],
    'done 🎉now https://x.org/a_b',
    '<p>done 🎉now <a href="https://x.org/a_b">https://x.org/a_b</a></p>',
    'the engine does not read ** between an emoji and a letter; sent without the bold',
  ],
  [
    'bold on a character that needs a backslash',
    [para('é', text('&', 'strong'), 'amp; ', text('kept?', 'em'))],
    'é\\&amp; kept?',
    '<p>é&amp;amp; kept?</p>',
    'the engine does not read ** before a backslash here; the block is sent without bold or italic',
  ],
  [
    'the stand-in character in text',
    [para('a  *x* b https://x.org/a_b')],
    'a  \\*x* b https://x.org/a_b',
    '<p>a  *x* b <a href="https://x.org/a_b">https://x.org/a_b</a></p>',
  ],
  [
    'numbered list near the largest number',
    [
      schema.node('ordered_list', { order: 999999999 }, [
        item(para('a')),
        item(para('b')),
      ]),
    ],
    '999999997. a\n999999998. b',
    '<ol start="999999997">\n<li>a</li>\n<li>b</li>\n</ol>',
  ],
  [
    'italic and bold overlapping inside a word',
    [para(text('ab', 'em'), text('cd', 'em', 'strong'), text('ef', 'strong'))],
    'abcdef',
    '<p>abcdef</p>',
    'markdown cannot overlap italic and bold inside one word; sent without them',
  ],
];

/** The addresses the engine links by itself in `markdown`, as written. */
function bareAddresses(markdown: string, inline = false): string[] {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const token = value as { type?: string; raw?: string };
      if (token.type === 'link' && token.raw && !/^[[<]/.test(token.raw)) {
        found.push(token.raw);
      } else Object.values(value).forEach(walk);
    }
  };
  walk(inline ? lexMarkdownInline(markdown) : lexMarkdown(markdown));
  return found;
}

describe('typed rich text', () => {
  beforeAll(() => loadMarkdownRenderer());

  const rows = TYPED.map(([name, typed, markdown, html, known]) => ({
    name,
    typed,
    markdown,
    html,
    known,
  }));

  it.each(rows)('$name', ({ typed, markdown, html, known }) => {
    const written = serializeMarkdown(schema.node('doc', null, [...typed]));
    expect(written).toBe(markdown);
    expect(renderMarkdown(written).html.trimEnd()).toBe(html);
    // No address is sent with a backslash in it, and every address the text has is linked.
    const hrefs = (html: string, texts?: readonly string[]) =>
      [...new DOMParser().parseFromString(html, 'text/html').links]
        .filter((link) => !texts || texts.includes(link.textContent ?? ''))
        .map((link) => link.getAttribute('href'));
    const plain = typed
      .map((block) => {
        const parts: string[] = [];
        block.descendants((node) => {
          if (node.isTextblock && !node.type.spec.code) {
            let line = '';
            node.forEach((child) => {
              const code = child.marks.some(
                (mark) => mark.type.name === 'code',
              );
              line += child.isText && !code ? child.text : '\n';
            });
            parts.push(line);
          }
          return !node.isTextblock;
        });
        return parts.join('\n\n');
      })
      .join('\n\n');
    const sent = hrefs(renderMarkdown(written).html);
    expect(sent.join()).not.toContain('%5C');
    if (known === undefined) {
      const bare = bareAddresses(plain);
      expect(sent).toEqual(
        expect.arrayContaining(hrefs(renderMarkdown(plain).html, bare)),
      );
    }
    // A block that fits no form of markdown must be a row that says so.
    expect(typed.every(writesAsShown)).toBe(known === undefined);
  });
});

const literal = (message: string) => /^\/plain[ \t]/.test(message);

describe('addresses beside syntax, generated', () => {
  beforeAll(() => loadMarkdownRenderer());

  const ADDRESSES = [
    'https://x.org/a',
    'https://x.org/a_b',
    'https://x.org/a*b~c(d)',
    'Https://x.org/a_b',
    'ftp://x.org/a_b',
    'www.x.org/a_b',
    'first_last@x.org',
    '<https://x.org/a_b>',
  ];
  const NEIGHBOURS = [
    ...[' ', '*', '_', '~', '`', '<', '[', ']', '('],
    ...[')', '#', '>', '-', '+', '1.', ':', '!', 'w'],
  ];
  const DISTRACTORS = ['*a*', '__init__', '[x](y)', '`c`', '2 * 3', '[1]: '];
  const POSITIONS = ['start', 'middle', 'end', 'item', 'quote', 'break'];
  const SIZES = [
    ADDRESSES.length,
    NEIGHBOURS.length,
    NEIGHBOURS.length,
    DISTRACTORS.length,
    POSITIONS.length,
  ];
  // Every 29th case of the product: 29 shares no factor with a size, so every value of
  // every dimension meets many values of the others.
  const STEP = 29;

  /** The typed blocks of case `id`, as plain text, and what holds them. */
  function build(id: number) {
    let rest = id;
    const [address, before, after, distractor, position] = SIZES.map((size) => {
      const digit = rest % size;
      rest = Math.floor(rest / size);
      return digit;
    });
    const core = NEIGHBOURS[before] + ADDRESSES[address] + NEIGHBOURS[after];
    const other = DISTRACTORS[distractor];
    const place = POSITIONS[position];
    const lines =
      place === 'start' || place === 'item'
        ? [`${core} and ${other}`]
        : place === 'end'
          ? [`${other} then ${core}`]
          : place === 'break'
            ? [other, `${core} end`]
            : [`${other} then ${core} end`];
    const typed = lines.map((line) => line.trim());
    const paragraph = para(
      ...typed.flatMap((line, index) => (index ? [br(), line] : [line])),
    );
    const block =
      place === 'item'
        ? list(item(paragraph))
        : place === 'quote'
          ? schema.node('blockquote', null, [paragraph])
          : paragraph;
    const wrappers =
      place === 'item' ? ['UL', 'LI'] : place === 'quote' ? ['BLOCKQUOTE'] : [];
    return { typed, block, allowed: ['P', 'BR', 'A', ...wrappers] };
  }

  const squeeze = (value: string) => value.replace(/\s+/g, ' ').trim();
  const links = (html: string) =>
    [...new DOMParser().parseFromString(html, 'text/html').links].map(
      (link) => `${link.textContent} -> ${link.getAttribute('href')}`,
    );

  /** What is wrong with how case `id` is sent, or nothing. */
  function check(id: number) {
    const { typed, block, allowed } = build(id);
    const written = serializeMarkdown(schema.node('doc', null, [block]));
    const html = renderMarkdown(written).html;
    const sent = new DOMParser().parseFromString(
      html.replace(/<br\s*\/?>/g, '\n'),
      'text/html',
    );
    const wrong: string[] = [];
    if (squeeze(sent.body.textContent ?? '') !== squeeze(typed.join('\n'))) {
      wrong.push('text');
    }
    // The links the editor shows: what the engine links in the text as typed.
    const expected = typed.flatMap((line) =>
      bareAddresses(line, true).flatMap((raw) =>
        links(renderMarkdown(raw).html),
      ),
    );
    if (links(html).join('\n') !== expected.join('\n')) wrong.push('links');
    const tags = [...sent.body.querySelectorAll('*')].map((el) => el.tagName);
    if (tags.some((tag) => !allowed.includes(tag))) wrong.push('elements');
    if (html.includes('%5C')) wrong.push('backslash in an address');
    return { wrong: wrong.join(', '), sent: links(html), expected };
  }

  /** Cases that cannot be sent as shown, by what is wrong with them. */
  const KNOWN: Record<string, number> = {
    // `*https://x.org/a*b` and the like: read as typed, the stars are italics and the address
    // ends at the second one; written as text, the address runs on. The two readings link
    // different text, so the address is sent as text, not as a link. Nothing else differs.
    links: 44,
  };

  it('sends every sampled case as typed, apart from the known limits', () => {
    const total = SIZES.reduce((product, size) => product * size, 1);
    const found: Record<string, number> = {};
    let cases = 0;
    for (let id = 0; id < total; id += STEP) {
      cases++;
      const { wrong, sent, expected } = check(id);
      if (wrong) found[wrong] = (found[wrong] ?? 0) + 1;
      if (wrong === 'links') {
        // The known shape and nothing else: the address with `*` and `~` in it, and the
        // only difference that its link is not sent.
        expect(ADDRESSES[id % ADDRESSES.length]).toBe('https://x.org/a*b~c(d)');
        expect(expected).toHaveLength(1);
        expect(expected[0]).toMatch(/^https:\/\/x\.org\/a/);
        expect(sent).toEqual([]);
      }
    }
    expect(cases).toBe(Math.ceil(total / STEP));
    expect(found).toEqual(KNOWN);
  }, 120_000);
});

describe('a message sent as typed', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('is written without backslashes, in every block', () => {
    const doc = schema.node('doc', null, [
      para('/plain *literally* [x]'),
      list(item(para('a_b *c*'))),
    ]);
    expect(serializeMarkdown(doc)).toBe(
      '/plain \\*literally* [x]\n\n- a_b \\*c*',
    );
    expect(serializeMarkdown(doc, undefined, literal)).toBe(
      '/plain *literally* [x]\n\n- a_b *c*',
    );
  });

  it('is decided on the whole message, as the sender reads it', () => {
    // `/plain` with nothing after it on its line is not the command.
    const doc = schema.node('doc', null, [para('/plain'), para('*a*')]);
    expect(serializeMarkdown(doc, undefined, literal)).toBe('/plain\n\n\\*a*');
  });

  it('is read as its source, so editing it cannot drop what looks like formatting', () => {
    const doc = parseMarkdown('/plain *literally*', literal);
    expect(doc.firstChild?.type.name).toBe('raw_block');
    expect(doc.textContent).toBe('/plain *literally*');
  });
});

describe('link definitions', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('are found when their name holds an escaped bracket', () => {
    const definition = parseMarkdown('[a\\]b]: https://example.org').child(0);
    const doc = schema.node('doc', null, [definition, para('see [x]')]);

    expect(serializeMarkdown(doc)).toContain('see \\[x]');
  });
});

describe('pasted content', () => {
  beforeAll(() => loadMarkdownRenderer());
  const pasted = (html: string) => {
    const dom = new DOMParser().parseFromString(html, 'text/html').body;
    return PMDOMParser.fromSchema(schema).parse(dom);
  };

  it('encodes the spaces in a link address, as the Link action does', () => {
    const written = serializeMarkdown(
      pasted('<p><a href="https://ok.example/x y">sp ace</a></p>'),
    );
    expect(written).toBe('[sp ace](https://ok.example/x%20y)');
    expect(renderMarkdown(written).html).toContain(
      '<a href="https://ok.example/x%20y">sp ace</a>',
    );
  });

  it.each([
    ['-5', '0. a'],
    ['1.5', '1. a'],
    ['abc', '1. a'],
    ['7', '7. a'],
  ])('reads a numbered list starting at %j as %j', (start, written) => {
    expect(
      serializeMarkdown(pasted(`<ol start="${start}"><li><p>a</p></li></ol>`)),
    ).toBe(written);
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

describe('a block whose neighbour changed', () => {
  beforeAll(() => loadMarkdownRenderer());

  it('closes a loaded code fence that a typed paragraph now follows', () => {
    const doc = parseMarkdown('```\ncode');
    expect(serializeMarkdown(doc)).toBe('```\ncode');
    const written = serializeMarkdown(
      schema.node('doc', null, [doc.child(0), para('typed *x*')]),
    );
    expect(written).toBe('```\ncode\n```\n\ntyped \\*x*');
    expect(renderMarkdown(written).html).toContain('<p>typed *x*</p>');
  });

  it.each([
    ['a [x][1] b [1][] c', 'a \\[x]\\[1] b \\[1]\\[] c'],
    ['see [1]', 'see \\[1]'],
  ])(
    'keeps typed %j text beside a loaded reference definition',
    (typed, as) => {
      const doc = parseMarkdown('[docs][1]\n\n[1]: https://example.org');
      const blocks: PMNode[] = [];
      doc.forEach((node) => blocks.push(node));
      const written = serializeMarkdown(
        schema.node('doc', null, [para(typed), ...blocks]),
      );
      expect(written).toBe(`${as}\n\n[docs][1]\n\n[1]: https://example.org`);
      const sent = new DOMParser().parseFromString(
        renderMarkdown(written).html,
        'text/html',
      );
      expect(sent.querySelector('p')?.textContent).toBe(typed);
      expect(sent.links).toHaveLength(1);
    },
  );

  it('writes an indented code block fenced when what it followed became a list', () => {
    const doc = parseMarkdown('text\n\n    code');
    const changed = schema.node('doc', null, [
      list(item(para('text'))),
      doc.child(1),
    ]);
    const written = serializeMarkdown(changed);
    expect(written).toBe('- text\n\n```\ncode\n```');
    expect(renderMarkdown(written).html).toContain('</ul>\n<pre>');
  });

  it.each([' - loaded', '-\tloaded', '- [ ] task'])(
    'keeps a typed list apart from a loaded %j before it',
    (loaded) => {
      const doc = parseMarkdown(loaded);
      const written = serializeMarkdown(
        schema.node('doc', null, [doc.child(0), list(item(para('typed')))]),
      );
      expect(written).toBe(`${loaded}\n\n* typed`);
      expect(renderMarkdown(written).html.match(/<ul/g)).toHaveLength(2);
    },
  );

  it('keeps a typed list apart from a loaded one beside it', () => {
    const doc = parseMarkdown('- loaded');
    const written = serializeMarkdown(
      schema.node('doc', null, [list(item(para('typed'))), doc.child(0)]),
    );
    expect(written).toBe('* typed\n\n- loaded');
    expect(renderMarkdown(written).html.match(/<ul>/g)).toHaveLength(2);
  });
});
