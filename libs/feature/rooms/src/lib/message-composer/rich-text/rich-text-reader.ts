import type { Token, Tokens } from 'marked';
import { Mark, type Node as PMNode } from 'prosemirror-model';
import { richTextSchema as schema, SAFE_LINK } from './rich-text-schema';

// The markdown engine's tokens as the editor's nodes. What the schema cannot show reads as
// null, and the caller keeps that markdown as its source.

/** Append text, merging it into a preceding run with the same marks. */
export function pushText(
  out: PMNode[],
  text: string,
  marks: readonly Mark[],
): void {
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
          pushText(out, link.raw, marked('address', { href: link.href }));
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
export function block(token: Token): PMNode | null {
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
            {
              order: typeof list.start === 'number' ? list.start : 1,
              tight: !list.loose,
            },
            items as PMNode[],
          )
        : schema.node('bullet_list', { tight: !list.loose }, items as PMNode[]);
    }
    default:
      return null;
  }
}
