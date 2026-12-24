import type { Token, Tokens } from 'marked';
import {
  defaultMarkdownSerializer,
  MarkdownSerializer,
} from 'prosemirror-markdown';
import { Mark, type Node as PMNode } from 'prosemirror-model';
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

const serializer = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    bullet_list: (state, node) => state.renderList(node, '  ', () => '- '),
    // The engine runs with `breaks`: a newline is a line break.
    hard_break: (state) => state.write('\n'),
    raw_block: (state, node) => {
      state.text(node.textContent, false);
      state.closeBlock(node);
    },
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
  // Typed `<b>` is text, not a tag the outgoing sanitizer would act on; and a line of `=`
  // under a line of text would turn that line into a heading.
  { escapeExtraCharacters: /<(?=[a-z/!?])|^=+\s*$/gi },
);

const trimEnd = (text: string) => text.replace(/\n+$/, '');

function serializeBlock(node: PMNode): string {
  return trimEnd(serializer.serialize(schema.node('doc', null, [node])));
}

/**
 * The document as markdown. A block read from markdown and not edited since is written as its
 * source; `fresh` names one to write from its content regardless.
 */
export function serializeMarkdown(doc: PMNode, fresh?: PMNode): string {
  let out = '';
  let previous: Origin | undefined;
  doc.forEach((node, _offset, index) => {
    const origin = node === fresh ? undefined : origins.get(node);
    const text = origin ? origin.source : serializeBlock(node);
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
      case 'escape':
        pushText(out, (token as Tokens.Text).text, marks);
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
          const mark = marked('link', { href: link.href, title: link.title });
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
 * holding its source. Call once the markdown engine has loaded.
 */
export function parseMarkdown(text: string): PMNode {
  const tokens = text.length > MAX_RICH_LENGTH ? [] : lexMarkdown(text);
  // The engine normalises some input (CRLF, whitespace-only lines) before it reads it; then
  // the tokens no longer add up to the source and the whole message stays literal.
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
