import { Schema } from 'prosemirror-model';
import { schema as markdownSchema } from 'prosemirror-markdown';

/** Addresses a link may carry; anything else is dropped on paste and refused by the link action. */
export const SAFE_LINK = /^(https?:|mailto:|matrix:)/i;

/** A link's address as a message can carry it: a space would end it where it is sent. */
export const linkHref = (href: string) => href.trim().replace(/\s/g, '%20');

/**
 * A numbered list's first number as markdown can write it: a whole number, small enough that
 * the last of its `items` still has at most nine digits.
 */
export function listStart(value: unknown, items: number): number {
  const start = Math.trunc(Number(value));
  if (!Number.isFinite(start)) return 1;
  return Math.max(0, Math.min(start, 999_999_999 - items));
}

/**
 * What the rich composer can show as formatting. Everything else a message may hold (a
 * heading, a table, a task list, HTML) lives in a `raw_block`: its markdown source, shown and
 * edited as text, and written back unchanged.
 */
export const richTextSchema: Schema = new Schema({
  nodes: markdownSchema.spec.nodes
    .remove('heading')
    .remove('horizontal_rule')
    .remove('image')
    .update('ordered_list', {
      ...markdownSchema.spec.nodes.get('ordered_list'),
      attrs: { order: { default: 1 }, tight: { default: true } },
      parseDOM: [
        {
          tag: 'ol',
          getAttrs: (dom) => ({
            order: listStart(
              dom.getAttribute('start') ?? 1,
              dom.children.length,
            ),
            tight: dom.hasAttribute('data-tight'),
          }),
        },
      ],
    })
    .update('bullet_list', {
      ...markdownSchema.spec.nodes.get('bullet_list'),
      attrs: { tight: { default: true } },
    })
    .addToEnd('raw_block', {
      content: 'text*',
      group: 'block',
      code: true,
      defining: true,
      marks: '',
      // Only its own copies parse back: a pasted <pre> is a code block.
      parseDOM: [{ tag: 'pre[data-raw-markdown]', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', { 'data-raw-markdown': '' }, ['code', 0]],
    }),
  marks: markdownSchema.spec.marks
    .update('link', {
      ...markdownSchema.spec.marks.get('link'),
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (dom) => {
            const href = linkHref(dom.getAttribute('href') ?? '');
            return SAFE_LINK.test(href) ? { href, title: null } : false;
          },
        },
      ],
      // No `href` in the editor: a link being written must not navigate.
      toDOM: (mark) => ['a', { 'data-href': String(mark.attrs['href']) }, 0],
    })
    .addToEnd('strike', {
      parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }],
      toDOM: () => ['s', 0],
    })
    // Text the markdown engine links by itself: a web or mail address written out. It is set
    // when markdown is read and when a block is written, never by the user, and is what tells
    // the writer to leave the address alone. It shows as the text it is.
    .addToEnd('address', {
      attrs: { href: {} },
      inclusive: false,
      toDOM: () => ['span', 0],
    }),
});
