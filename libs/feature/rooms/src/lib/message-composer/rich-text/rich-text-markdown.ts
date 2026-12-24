import type { Token, Tokens } from 'marked';
import {
  defaultMarkdownSerializer,
  MarkdownSerializer,
} from 'prosemirror-markdown';
import { Fragment, Mark, type Node as PMNode } from 'prosemirror-model';
import { lexMarkdown, renderMarkdown } from '@trinity/util/matrix';
import { richTextSchema as schema, SAFE_LINK } from './rich-text-schema';

/** Where a top-level block came from in the markdown it was read from. */
interface Origin {
  /** The block's exact source. */
  readonly source: string;
  /** The blank lines that followed it. */
  readonly gap: string;
  /** The block that followed it, or null for the last. */
  next: PMNode | null;
  /** Blank lines before the first block. */
  readonly lead?: string;
}

/**
 * The source of every block read from markdown, by node identity. ProseMirror documents share
 * the nodes an edit did not reach, so a block still in this map is a block nobody touched and
 * is written back as its source, byte for byte.
 */
const origins = new WeakMap<PMNode, Origin>();

// shortcut: a longer message is one literal block, because the check below renders the
// message once per block. Raise it if long drafts need formatting.
const MAX_RICH_LENGTH = 20_000;

/** Whether to backslash the `index`th character of a block that markdown could read as syntax. */
type EscapePlan = (index: number, inAddress: boolean) => boolean;

/** The plan and count of the block being written; see {@link render}. */
let plan: EscapePlan = () => false;
let seen = 0;

// What markdown may read as syntax in running text, and a number's `.` or `)` at a line start.
const SYNTAX = /[\\`*_[\]<>&~|#+=-]|(?<=^\d{1,9})[.)]/g;
const ADDRESS = /(?:https?:\/\/|www\.)\S+|\S+@\S+/g;

function escapeText(text: string): string {
  const addresses = [...text.matchAll(ADDRESS)].map(
    (match) => [match.index, match.index + match[0].length] as const,
  );
  return text.replace(SYNTAX, (char, offset: number) =>
    plan(
      seen++,
      addresses.some(([from, to]) => offset >= from && offset < to),
    )
      ? `\\${char}`
      : char,
  );
}

const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    bullet_list: (state, node) => state.renderList(node, '  ', () => '- '),
    // The engine runs with `breaks`: a newline is a line break. A second one in a row would
    // end the paragraph, so it is written as a backslash break.
    hard_break: (state, _node, parent, index) =>
      state.write(index > 0 && !parent.child(index - 1).isText ? '\\\n' : '\n'),
    raw_block: (state, node) => {
      state.text(node.textContent, false);
      state.closeBlock(node);
    },
    // The library's own escaping is not used: it misses some syntax and breaks addresses.
    text: (state, node) =>
      state.text(
        (state as unknown as { inAutolink?: boolean }).inAutolink
          ? (node.text ?? '')
          : escapeText(node.text ?? ''),
        false,
      ),
  },
  {
    ...defaultMarkdownSerializer.marks,
    strike: {
      open: '~~',
      close: '~~',
      mixable: true,
      expelEnclosingWhitespace: true,
    },
  },
);

const trimEnd = (text: string) => text.replace(/\n+$/, '');

function render(node: PMNode, escape: EscapePlan): string {
  plan = escape;
  seen = 0;
  return trimEnd(serializer.serialize(schema.node('doc', null, [node])));
}

/** One pass of {@link sendable} over a paragraph's children. */
function trimLines(nodes: readonly PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  nodes.forEach((node, index) => {
    if (!node.isText) {
      // A break that opens the paragraph is dropped; one that ends it is dropped below.
      if (out.length) out.push(node);
      return;
    }
    let text = node.text ?? '';
    if (!nodes[index - 1]?.isText) text = text.replace(/^[ \t]+/, '');
    if (!nodes[index + 1]?.isText) text = text.replace(/[ \t]+$/, '');
    if (text) out.push(schema.text(text, node.marks));
  });
  while (out.length && !out[out.length - 1].isText) out.pop();
  return out;
}

/**
 * The block as a message can carry it. Markdown has no spaces at the edges of a line, no line
 * break at the edges of a paragraph and no empty paragraph inside a quote or a list item, and
 * none of them shows in a sent message.
 */
function sendable(node: PMNode): PMNode {
  if (node.isLeaf || node.type.spec.code) return node;
  let nodes: PMNode[] = [];
  node.forEach((child) => nodes.push(child));
  if (node.isTextblock) {
    for (let before = -1; before !== nodes.length;) {
      before = nodes.length;
      nodes = trimLines(nodes);
    }
  } else {
    nodes = nodes
      .map(sendable)
      // A list item keeps its first paragraph: the schema requires one.
      .filter(
        (child, index) =>
          child.type.name !== 'paragraph' ||
          child.childCount > 0 ||
          (index === 0 && node.type.name === 'list_item'),
      );
  }
  return node.copy(Fragment.from(nodes));
}

/** The one block `markdown` is read as, or null. */
function readBlock(markdown: string): PMNode | null {
  const tokens = lexMarkdown(markdown).filter(
    (token) => token.type !== 'space',
  );
  return tokens.length === 1 ? block(tokens[0]) : null;
}

const unspaced = (text: string) => text.replace(/\s+/g, '');

/**
 * Whether `markdown` is sent as what `node` shows: the engine reads it back as the same block,
 * and the message it renders has the same text.
 */
function fits(markdown: string, node: PMNode): boolean {
  if (!readBlock(markdown)?.eq(node)) return false;
  const sent = new DOMParser().parseFromString(
    renderMarkdown(markdown).html,
    'text/html',
  );
  return unspaced(sent.body.textContent ?? '') === unspaced(node.textContent);
}

// shortcut: a block with more syntax characters than this keeps every backslash it was given,
// because dropping the needless ones reads the block once per character. Raise it if long
// blocks come out over-escaped.
const MAX_ESCAPES_TRIED = 48;

/** Markdown for an edited block, by block: nodes an edit did not reach keep theirs. */
const written = new WeakMap<PMNode, string>();

/**
 * Markdown for a block from its content: the form with the fewest backslashes that is sent as
 * what the block shows.
 */
function writeBlock(original: PMNode): string {
  const cached = written.get(original);
  if (cached !== undefined) return cached;
  const node = sendable(original);
  const markdown =
    node.type.name === 'raw_block'
      ? render(node, () => false)
      : node.textContent === '' && !node.type.spec.code
        ? ''
        : leastEscaped(node);
  written.set(original, markdown);
  return markdown;
}

function leastEscaped(node: PMNode): string {
  const plain = render(node, () => false);
  if (fits(plain, node)) return plain;
  // Addresses are left alone first: a backslash inside one would be sent as part of it.
  for (const inAddresses of [false, true]) {
    const dropped = new Set<number>();
    const escape: EscapePlan = (index, inAddress) =>
      (inAddresses || !inAddress) && !dropped.has(index);
    let markdown = render(node, escape);
    if (!fits(markdown, node)) continue;
    const count = seen;
    // From the end, so the backslash that stays is the one that opens a pair: `\*x*`.
    for (let i = count - 1; count <= MAX_ESCAPES_TRIED && i >= 0; i--) {
      dropped.add(i);
      const without = render(node, escape);
      if (fits(without, node)) markdown = without;
      else dropped.delete(i);
    }
    return markdown;
  }
  // shortcut: nothing read back as this block (bold that ends in punctuation and runs into a
  // word is one case), so it goes out fully escaped and may differ by a space. Give such
  // blocks a form that fits if they turn out to matter.
  return render(node, () => true);
}

/** A paragraph's text, one line per line break. */
function lines(node: PMNode): string {
  let text = '';
  node.forEach((child) => (text += child.isText ? child.text : '\n'));
  return text;
}

/**
 * The document as markdown. A block read from markdown and not edited since is written as its
 * source; `fresh` names one to write from its content regardless.
 *
 * `literal` says whether a message is sent as typed rather than read as markdown (`/plain`);
 * the paragraphs of such a message are written as their text.
 */
export function serializeMarkdown(
  doc: PMNode,
  fresh?: PMNode,
  literal: (text: string) => boolean = () => false,
): string {
  const first = doc.firstChild;
  const asTyped =
    first?.type.name === 'paragraph' && literal(lines(first).trim());
  let out = '';
  let previous: Origin | undefined;
  doc.forEach((node, _offset, index) => {
    const origin = node === fresh ? undefined : origins.get(node);
    const text = origin
      ? origin.source
      : asTyped && node.type.name === 'paragraph'
        ? lines(node).trim()
        : writeBlock(node);
    if (index === 0) {
      out = (origin?.lead ?? '') + text;
    } else if (origin && previous?.next === node) {
      out += previous.gap + text;
    } else if (text) {
      out = out ? `${trimEnd(out)}\n\n${text}` : text;
    }
    previous = origin;
  });
  return previous?.next === null ? out + previous.gap : trimEnd(out);
}

function rawBlock(source: string): PMNode {
  const body = trimEnd(source);
  return schema.node('raw_block', null, body ? schema.text(body) : []);
}

/** Append text, merging it into a preceding run with the same marks. */
function pushText(out: PMNode[], text: string, marks: readonly Mark[]): void {
  if (!text) return;
  const last = out.at(-1);
  if (last?.isText && Mark.sameSet(last.marks, marks)) {
    out[out.length - 1] = schema.text((last.text ?? '') + text, marks);
  } else {
    out.push(schema.text(text, marks));
  }
}

/** `&amp;` and its kind as the characters a message shows for them. */
function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  const decoder = document.createElement('textarea');
  decoder.innerHTML = text;
  return decoder.value;
}

/** Inline tokens as nodes, or null when one of them is nothing the schema can show. */
function inline(
  tokens: readonly Token[],
  marks: readonly Mark[],
  out: PMNode[] = [],
): PMNode[] | null {
  const marked = (name: string, attrs?: Record<string, unknown>) =>
    schema.mark(name, attrs).addToSet(marks);
  for (const token of tokens) {
    let ok: unknown = true;
    switch (token.type) {
      case 'text':
        pushText(out, decodeEntities((token as Tokens.Text).text), marks);
        break;
      case 'escape':
        pushText(out, (token as Tokens.Escape).text, marks);
        break;
      case 'codespan':
        pushText(out, (token as Tokens.Codespan).text, marked('code'));
        break;
      case 'br':
        out.push(schema.node('hard_break'));
        break;
      case 'strong':
        ok = inline((token as Tokens.Strong).tokens, marked('strong'), out);
        break;
      case 'em':
        ok = inline((token as Tokens.Em).tokens, marked('em'), out);
        break;
      case 'del':
        ok = inline((token as Tokens.Del).tokens, marked('strike'), out);
        break;
      case 'link': {
        const link = token as Tokens.Link;
        if (!/^[[<]/.test(link.raw)) {
          // A bare address stays the text it was typed as.
          pushText(out, link.raw, marks);
        } else if (SAFE_LINK.test(link.href)) {
          const mark = marked('link', {
            href: link.href,
            title: link.title ?? null,
          });
          ok = inline(link.tokens, mark, out);
        } else {
          ok = null;
        }
        break;
      }
      default:
        ok = null;
    }
    if (!ok) return null;
  }
  return out;
}

function blocks(tokens: readonly Token[]): PMNode[] | null {
  const out: PMNode[] = [];
  for (const token of tokens) {
    if (token.type === 'space') continue;
    const node = block(token);
    if (!node) return null;
    out.push(node);
  }
  return out;
}

function listItem(item: Tokens.ListItem): PMNode | null {
  if (item.task) return null;
  const content = blocks(item.tokens);
  if (!content) return null;
  return schema.node(
    'list_item',
    null,
    content.length ? content : [schema.node('paragraph')],
  );
}

/** A block token as a node, or null when it is nothing the schema can show. */
function block(token: Token): PMNode | null {
  switch (token.type) {
    case 'paragraph':
    case 'text': {
      const text = token as Tokens.Paragraph | Tokens.Text;
      const content = inline(text.tokens ?? [text], Mark.none);
      return content && schema.node('paragraph', null, content);
    }
    case 'code': {
      const code = token as Tokens.Code;
      return schema.node(
        'code_block',
        { params: code.lang ?? '' },
        code.text ? schema.text(code.text) : [],
      );
    }
    case 'blockquote': {
      const content = blocks((token as Tokens.Blockquote).tokens);
      return content?.length ? schema.node('blockquote', null, content) : null;
    }
    case 'list': {
      const list = token as Tokens.List;
      const items = list.items.map(listItem);
      if (items.includes(null)) return null;
      return list.ordered
        ? schema.node(
            'ordered_list',
            { order: Number(list.start) || 1, tight: !list.loose },
            items as PMNode[],
          )
        : schema.node('bullet_list', { tight: !list.loose }, items as PMNode[]);
    }
    default:
      return null;
  }
}

interface SourceBlock {
  node: PMNode;
  readonly source: string;
  gap: string;
}

/** Build the document and record where each of its blocks came from. */
function assemble(parts: readonly SourceBlock[], lead: string): PMNode {
  parts.forEach(({ node, source, gap }, index) =>
    origins.set(node, {
      source,
      gap,
      next: parts[index + 1]?.node ?? null,
      lead: index === 0 ? lead : undefined,
    }),
  );
  return schema.node(
    'doc',
    null,
    parts.map((part) => part.node),
  );
}

/**
 * Markdown as a document the rich composer can edit.
 *
 * Nothing is lost or rewritten by reading: {@link serializeMarkdown} of the result is `text`
 * itself. A block becomes editable formatting only when writing it back from its content
 * would leave the message rendering exactly as it does now; any other block is a `raw_block`
 * holding its source. `literal` is as for {@link serializeMarkdown}. Call once the markdown
 * engine has loaded.
 */
export function parseMarkdown(
  text: string,
  literal: (text: string) => boolean = () => false,
): PMNode {
  const tokens =
    text.length > MAX_RICH_LENGTH || literal(text) ? [] : lexMarkdown(text);
  // The engine normalises some input (CRLF, whitespace-only lines) before it reads it; then
  // the tokens no longer add up to the source and the whole message stays literal. So does a
  // message that is sent as typed.
  if (tokens.map((token) => token.raw).join('') !== text) {
    return assemble([{ node: rawBlock(text), source: text, gap: '' }], '');
  }
  const parts: SourceBlock[] = [];
  let lead = '';
  for (const token of tokens) {
    const last = parts.at(-1);
    if (token.type !== 'space') {
      parts.push({
        node: block(token) ?? rawBlock(token.raw),
        source: token.raw,
        gap: '',
      });
    } else if (last) {
      last.gap += token.raw;
    } else {
      lead += token.raw;
    }
  }
  if (parts.length === 0) {
    return assemble(
      [{ node: schema.node('paragraph'), source: '', gap: '' }],
      text,
    );
  }
  const doc = assemble(parts, lead);
  const rendered = renderMarkdown(text).html;
  let demoted = false;
  for (const part of parts) {
    if (part.node.type.name === 'raw_block') continue;
    if (renderMarkdown(serializeMarkdown(doc, part.node)).html !== rendered) {
      part.node = rawBlock(part.source);
      demoted = true;
    }
  }
  return demoted ? assemble(parts, lead) : doc;
}
