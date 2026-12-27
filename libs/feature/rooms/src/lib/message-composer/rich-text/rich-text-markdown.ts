import type { Tokens } from 'marked';
import {
  defaultMarkdownSerializer,
  MarkdownSerializer,
} from 'prosemirror-markdown';
import { Fragment, Mark, type Node as PMNode } from 'prosemirror-model';
import {
  lexMarkdown,
  lexMarkdownInline,
  renderMarkdown,
} from '@trinity/util/matrix';
import { block, pushText } from './rich-text-reader';
import { listStart, richTextSchema as schema } from './rich-text-schema';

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

// shortcut: a message with more characters or more parts (blocks, and the gaps between them) is
// one literal block, so that reading it stays quick. Raise them if long drafts need formatting.
const MAX_RICH_LENGTH = 20_000;
const MAX_RICH_PARTS = 1_000;

// The engine looks for the end of each bold, italic or strikethrough in all the text after its
// start, so its time grows with the square of how many starts there are. One with a backslash
// counts too: settling the block tries it without.
const MAX_FORMAT_STARTS = 300;
const FORMAT_START = /(?<![*~])[*~]+(?=[^\s*~])|(?<!\w)_+(?=[^\s_])/g;

// The editor draws nested quotes and lists by recursion, and overflows the stack near a thousand.
const MAX_DEPTH = 100;

// How many characters reading a message may render to check its blocks, one render of the whole
// message for each block that is not written back as its source. Past it a block stays literal.
const MAX_CHECKED_LENGTH = 1_000_000;

// Each try reads the whole block again. A block that needs more keeps some backslashes it could
// do without, which only the message's plain-text body and the plain composer show.
const MAX_DROP_TRIES = 100;

/** Whether to backslash the `index`th character of a block that markdown could read as syntax. */
type EscapePlan = (index: number) => boolean;

/** The plan and count of the block being written; see {@link render}. */
let plan: EscapePlan = () => false;
let seen = 0;
/** Where each backslash of the block just written went: its character's index, and offset. */
let escapes: { index: number; at: number }[] = [];
/** Write backslashes inside addresses too: the last resort, which sends them as text. */
let unlinking = false;

// What markdown may read as syntax in running text; a number's `.` or `)` at a line start;
// and what makes the engine link an address, so that text it must not link can be kept text.
const SYNTAX = /[\\`*_[\]<>&~|#+=-]|(?<=^\d{1,9})[.)]|:(?=\/\/)|(?<=www)\.|@/gi;
// Stands for a backslash while a block is written, so that each can be found afterwards.
const ESCAPE = '\uE100';

/** What is written for a backslash: {@link ESCAPE}, unless the text itself holds one. */
let backslash = ESCAPE;
/** Give every `[` a backslash, whatever the plan: see {@link writeDocument}. */
let closingBrackets = false;

const escapeText = (text: string) =>
  text.replace(SYNTAX, (char) => {
    const index = seen++;
    if (!plan(index) && !(closingBrackets && char === '[')) return char;
    escapes.push({ index, at: -1 });
    return backslash + char;
  });

/**
 * The addresses the engine links by itself in `tokens`: written out, not `[text](address)` or
 * `<address>`.
 */
function bareLinks(
  tokens: readonly unknown[],
  out: Tokens.Link[] = [],
): Tokens.Link[] {
  for (const token of tokens) {
    if (Array.isArray(token)) {
      bareLinks(token, out);
      continue;
    }
    if (!token || typeof token !== 'object') continue;
    const link = token as Partial<Tokens.Link>;
    if (link.type === 'link' && link.raw && !/^[[<]/.test(link.raw)) {
      out.push(link as Tokens.Link);
      continue;
    }
    // Whatever the token nests: inline tokens, list items, table cells.
    for (const value of Object.values(token)) {
      if (Array.isArray(value)) bareLinks(value, out);
    }
  }
  return out;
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
    // An address is not given a backslash: it would be sent as part of the address.
    text: (state, node) =>
      state.text(
        (state as unknown as { inAutolink?: boolean }).inAutolink ||
          (!unlinking &&
            node.marks.some((mark) => mark.type.name === 'address'))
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
    address: { open: '', close: '', mixable: true },
  },
);

const trimEnd = (text: string) => text.replace(/\n+$/, '');

function render(node: PMNode, escape: EscapePlan, unlink = false): string {
  plan = escape;
  seen = 0;
  escapes = [];
  unlinking = unlink;
  // Text that holds the stand-in character itself is written with real backslashes and no
  // record of where they went: `unabsorbed` then frees nothing, and a block that needed it
  // ends fully escaped.
  const tracked = !node.textContent.includes(ESCAPE);
  backslash = tracked ? ESCAPE : '\\';
  const marked = serializer.serialize(schema.node('doc', null, [node]));
  if (!tracked) {
    escapes = [];
    return trimEnd(marked);
  }
  let at = -1;
  for (const escape of escapes) {
    at = marked.indexOf(ESCAPE, at + 1);
    escape.at = at;
  }
  return trimEnd(marked.replaceAll(ESCAPE, '\\'));
}

/**
 * The characters that must go without a backslash because the engine would read it into the
 * address before them: `https://x.org/a\*` links `https://x.org/a\`.
 */
function unabsorbed(node: PMNode): Set<number> {
  const bare = new Set<number>();
  // Each round frees at least one character; a block has few addresses.
  for (let round = 0; round < 32; round++) {
    const markdown = render(node, (index) => !bare.has(index));
    const written = escapes;
    let from = 0;
    let freed = false;
    for (const link of bareLinks(lexMarkdown(markdown))) {
      const start = markdown.indexOf(link.raw, from);
      if (start < 0) continue;
      from = start + link.raw.length;
      for (const { index, at } of written) {
        if (at >= start && at < from) {
          bare.add(index);
          freed = true;
        }
      }
    }
    if (!freed) break;
  }
  return bare;
}

/** The marks markdown writes with delimiters that must touch the text they enclose. */
const TIGHT_MARKS = ['strong', 'em', 'strike'];

/** The paragraphs, as {@link sendable} made them, whose address lost formatting. */
const unformatted = new WeakSet<PMNode>();

/**
 * Mark the addresses the engine links in the paragraph's text, read as a whole, so that they
 * are written untouched. Markdown cannot format or link part of a written-out address, so one
 * that formatting starts or ends inside loses it; returns whether one did.
 */
function markAddresses(cells: PMNode[]): boolean {
  const address = schema.marks['address'];
  const text = cells.map((cell) => (cell.isText ? cell.text : '\n')).join('');
  // Whatever the engine links has one of these; the engine decides what is an address.
  if (!/:\/\/|www\.|@/i.test(text)) return false;
  let from = 0;
  let lossy = false;
  // Read as a paragraph's text: at the start of a line the same text could be read as a
  // link definition or a list, and hide the address.
  for (const link of bareLinks(lexMarkdownInline(text))) {
    const start = text.indexOf(link.raw, from);
    if (start < 0) continue;
    from = start + link.raw.length;
    const range = cells.slice(start, from);
    const uniform = range.every((cell) =>
      Mark.sameSet(cell.marks, range[0].marks),
    );
    const marked = (name: string) =>
      range.some((cell) => schema.marks[name].isInSet(cell.marks));
    // All of it inside a link is the link's text, and all of it as code is code: neither is
    // linked by the engine.
    if (uniform && (marked('link') || marked('code'))) continue;
    lossy ||= !uniform;
    for (let index = start; index < from; index++) {
      let marks = cells[index].marks;
      if (!uniform) {
        for (const name of [...TIGHT_MARKS, 'code', 'link']) {
          marks = schema.marks[name].removeFromSet(marks);
        }
      }
      cells[index] = cells[index].mark(
        address.create({ href: link.href }).addToSet(marks),
      );
    }
  }
  return lossy;
}

/**
 * A paragraph's children as markdown can mark them: a line break carries no mark, bold,
 * italic and strikethrough neither start nor end with a space, and addresses are marked as
 * {@link markAddresses} says.
 */
function settleMarks(nodes: readonly PMNode[]): {
  nodes: PMNode[];
  lossy: boolean;
} {
  const address = schema.marks['address'];
  // One cell per UTF-16 unit, so that a cell's index is its offset in the text.
  const cells = nodes.flatMap((node) =>
    node.isText
      ? (node.text ?? '')
          .split('')
          .map((char) => schema.text(char, address.removeFromSet(node.marks)))
      : [node.mark(Mark.none)],
  );
  const lossy = markAddresses(cells);
  if (!cells.some((cell) => cell.marks.length)) {
    return { nodes: [...nodes], lossy };
  }
  const blank = (cell: PMNode) => !cell.isText || /\s/.test(cell.text ?? '');
  for (const name of TIGHT_MARKS) {
    const type = schema.marks[name];
    const order = cells.map((_cell, index) => index);
    // Once from each end: blank cells lose the mark until the run's first real character.
    for (const indexes of [order, [...order].reverse()]) {
      let inside = false;
      for (const index of indexes) {
        const cell = cells[index];
        if (!type.isInSet(cell.marks)) inside = false;
        else if (inside || !blank(cell)) inside = true;
        else cells[index] = cell.mark(type.removeFromSet(cell.marks));
      }
    }
  }
  const out: PMNode[] = [];
  for (const cell of cells) {
    if (cell.isText) pushText(out, cell.text ?? '', cell.marks);
    else out.push(cell);
  }
  return { nodes: out, lossy };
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
 * The block as a message can carry it. Markdown has no spaces at the edges of a line or of a
 * bold run, no line break at the edges of a paragraph and no empty paragraph inside a quote or
 * a list item, and none of them shows in a sent message.
 */
function sendable(node: PMNode): PMNode {
  if (node.isLeaf || node.type.spec.code) return node;
  // Kept by node, so that a list item an edit did not reach is the same node again and
  // `settled` below still knows it.
  let result = sendables.get(node);
  if (!result) sendables.set(node, (result = makeSendable(node)));
  return result;
}

const sendables = new WeakMap<PMNode, PMNode>();

function makeSendable(node: PMNode): PMNode {
  let nodes: PMNode[] = [];
  node.forEach((child) => nodes.push(child));
  let lossy = false;
  if (node.isTextblock) {
    const trim = () => {
      for (let before = -1; before !== nodes.length;) {
        before = nodes.length;
        nodes = trimLines(nodes);
      }
    };
    // Trimmed first: spaces that start a line are not part of what the engine reads, and
    // with them an address could be read as code.
    trim();
    ({ nodes, lossy } = settleMarks(nodes));
    trim();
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
  const settled = node.copy(Fragment.from(nodes));
  if (lossy) unformatted.add(settled);
  if (!('tight' in node.attrs)) return settled;
  // Markdown has no flag for a loose list: a list is loose when an item holds more than its
  // text and lists inside it, and can only be when it has a second item.
  const plainItems = nodes.every((item) => {
    let plain = true;
    item.forEach((child, _offset, index) => {
      plain &&= index === 0 || 'tight' in child.attrs;
    });
    return plain;
  });
  const tight = plainItems && (!!node.attrs['tight'] || nodes.length < 2);
  const attrs = { ...node.attrs, tight };
  if ('order' in attrs)
    attrs['order'] = listStart(attrs['order'], nodes.length);
  return settled.type.create(attrs, settled.content);
}

/** The one block `markdown` is read as, or null. */
function readBlock(markdown: string): PMNode | null {
  const tokens = lexMarkdown(markdown).filter(
    (token) => token.type !== 'space',
  );
  return tokens.length === 1 ? block(tokens[0]) : null;
}

const unspaced = (text: string) => text.replace(/\s+/g, '');

/** A block with its spaces left out: what {@link Written.exact} being false tolerates. */
function spaceless(node: PMNode): string {
  if (node.isText) {
    const marks = node.marks
      .map((mark) => mark.type.name + JSON.stringify(mark.attrs))
      .join();
    return [...unspaced(node.text ?? '')]
      .map((char) => `${char}${marks};`)
      .join('');
  }
  let content = '';
  node.forEach((child) => (content += spaceless(child)));
  return `${node.type.name}${JSON.stringify(node.attrs)}(${content})`;
}

/** Whether the message `markdown` renders has the text `node` shows. */
function sameText(markdown: string, node: PMNode): boolean {
  const sent = new DOMParser().parseFromString(
    renderMarkdown(markdown).html,
    'text/html',
  );
  return unspaced(sent.body.textContent ?? '') === unspaced(node.textContent);
}

interface Written {
  readonly markdown: string;
  /** The engine reads the markdown back as exactly the block; false: spaces may differ. */
  readonly exact: boolean;
  /** Which of the block's syntax characters got a backslash, and how many it has. */
  readonly escape: EscapePlan;
  readonly count: number;
  /** What was written, which is not always the block: see {@link plainer}. */
  readonly node: PMNode;
  /** Addresses were given backslashes too. */
  readonly unlinked?: boolean;
}

/** Markdown for an edited block, by block: nodes an edit did not reach keep theirs. */
const written = new WeakMap<PMNode, Written>();
/** The same for the paragraphs inside a list or a quote, by their {@link sendable} form. */
const settled = new WeakMap<PMNode, Written>();

function write(original: PMNode): Written {
  let result = written.get(original);
  if (!result) {
    const node = sendable(original);
    const asIs = { exact: true, escape: () => false, count: 0, node };
    result =
      node.type.name === 'raw_block'
        ? { ...asIs, markdown: render(node, () => false) }
        : node.textContent === '' && !node.type.spec.code
          ? { ...asIs, markdown: '' }
          : node.isTextblock
            ? leastEscaped(node)
            : composed(node);
    written.set(original, result);
  }
  return result;
}

/**
 * A seam for the tests, which have no other way to see that a block was not written as
 * shown. Whether an edited block is sent exactly as the editor shows it. The known exceptions are
 * formatting markdown cannot place (bold that ends in punctuation and runs into a word) and
 * formatting on part of an address, which is dropped.
 */
export function writesAsShown(block: PMNode): boolean {
  let shown = write(block).exact;
  const node = sendable(block);
  node.descendants((child) => {
    shown &&= !unformatted.has(child);
  });
  return shown && !unformatted.has(node);
}

/**
 * A list or a quote, written with the backslashes each of its paragraphs needs on its own, so
 * that an edit in one item does not settle every other item again. When the whole does not
 * read back as the block, it is settled as a whole.
 */
function composed(node: PMNode): Written {
  const parts: { from: number; written: Written }[] = [];
  let count = 0;
  node.descendants((child) => {
    if (!child.isTextblock) return true;
    if (!child.type.spec.code) {
      let part = settled.get(child);
      if (!part) settled.set(child, (part = leastEscaped(child)));
      parts.push({ from: count, written: part });
      count += part.count;
    }
    return false;
  });
  // A paragraph that did not read back exactly has no plan to reuse.
  if (!parts.every((part) => part.written.exact)) return leastEscaped(node);
  const escape: EscapePlan = (index) => {
    let at = parts.length - 1;
    while (at > 0 && parts[at].from > index) at--;
    const part = parts[at];
    return !!part && part.written.escape(index - part.from);
  };
  const markdown = render(node, escape);
  return readBlock(markdown)?.eq(node) && sameText(markdown, node)
    ? { markdown, exact: true, escape, count, node }
    : leastEscaped(node);
}

/**
 * Markdown for a block from its content: the form with the fewest backslashes that the engine
 * reads back as the block, and whose rendered message has the block's text.
 */
function leastEscaped(node: PMNode): Written {
  const exactly = (markdown: string) => !!readBlock(markdown)?.eq(node);
  const shape = spaceless(node);
  const nearly = (markdown: string) => {
    const read = readBlock(markdown);
    return !!read && spaceless(read) === shape;
  };
  const plain = render(node, () => false);
  const count = seen;
  if (exactly(plain) && sameText(plain, node)) {
    return { markdown: plain, exact: true, escape: () => false, count, node };
  }
  // Everything escaped, except what the engine would read into an address.
  const bare = unabsorbed(node);
  const escaped = render(node, (index) => !bare.has(index));
  for (const reads of [exactly, nearly]) {
    if (!reads(escaped) || !sameText(escaped, node)) continue;
    // Drop the backslashes that are not needed, by halves so that a long block with one
    // needed backslash is read a few times and not once per character. The later half goes
    // first, so the backslash that stays is the one that opens a pair: `\*x*`.
    //
    // shortcut: a block is settled again from nothing on each edit in it, so a long one where
    // many backslashes are needed, or that fits no form, takes a few hundred milliseconds per
    // keystroke. Start from the last result if such blocks turn out to be written.
    const dropped = new Set<number>();
    const escape: EscapePlan = (index) =>
      !bare.has(index) && !dropped.has(index);
    let tries = 0;
    const drop = (from: number, to: number): void => {
      if (++tries > MAX_DROP_TRIES) return;
      for (let i = from; i < to; i++) dropped.add(i);
      if (reads(render(node, escape))) return;
      for (let i = from; i < to; i++) dropped.delete(i);
      if (to - from < 2) return;
      const middle = (from + to) >> 1;
      drop(middle, to);
      drop(from, middle);
    };
    drop(0, count);
    const least = render(node, escape);
    const exact = reads === exactly;
    // The rendered text is compared once, not per try: it is the slow check.
    return sameText(least, node)
      ? { markdown: least, exact, escape, count, node }
      : {
          markdown: escaped,
          exact,
          escape: (index) => !bare.has(index),
          count,
          node,
        };
  }
  // Bold, italic or strikethrough whose symbols the engine does not read where they stand
  // (next to an emoji, or to a character that needs a backslash): the text without that
  // formatting is closer to what the editor shows than the text with stars in it.
  const plainText = plainer(node);
  if (!plainText.eq(node)) return { ...leastEscaped(plainText), exact: false };
  // Nothing read back as this block. Everything is escaped, addresses too: they are sent as
  // text, not links, and nothing typed is lost or turned into formatting.
  return {
    markdown: render(node, () => true, true),
    exact: false,
    escape: () => true,
    count: seen,
    node,
    unlinked: true,
  };
}

/** The block without bold, italic and strikethrough. */
function plainer(node: PMNode): PMNode {
  if (node.isText) {
    return node.mark(
      TIGHT_MARKS.reduce(
        (marks, name) => schema.marks[name].removeFromSet(marks),
        node.marks,
      ),
    );
  }
  if (node.isLeaf) return node;
  const nodes: PMNode[] = [];
  node.forEach((child) => nodes.push(plainer(child)));
  return node.copy(Fragment.from(nodes));
}

/** A code fence that nothing closes: whatever follows it would be read as its code. */
function isOpenFence(source: string): boolean {
  const lines = trimEnd(source).split('\n');
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0])?.[1];
  if (!fence) return false;
  const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`);
  return lines.length < 2 || !closing.test(lines[lines.length - 1]);
}

// The marker of a list written at the left edge, as ` - a` and `-\ta` also are.
const BULLET = /^ {0,3}([-*+])[ \t]/;
const bulletOf = (node: PMNode | null | undefined, text: string) =>
  node && ['bullet_list', 'raw_block'].includes(node.type.name)
    ? BULLET.exec(text)?.[1]
    : undefined;

/** A written block again, with a backslash before every `[`. */
function rewrite(block: Written): string {
  if (!block.markdown.includes('[')) return block.markdown;
  closingBrackets = true;
  try {
    return render(block.node, block.escape, block.unlinked);
  } finally {
    closingBrackets = false;
  }
}

/**
 * `brackets`: the message defines link references (`[1]: https://…`), which turn a later
 * `[1]` into a link, so every `[` typed as text gets a backslash.
 */
function writeDocument(
  doc: PMNode,
  fresh: PMNode | undefined,
  asTyped: boolean,
  brackets = false,
) {
  let out = '';
  let previous: Origin | undefined;
  let before: { node: PMNode; text: string } | undefined;
  doc.forEach((node, _offset, index) => {
    let origin = node === fresh ? undefined : origins.get(node);
    const follows = !!origin && previous?.next === node;
    // An indented code block is code only after what it followed; after anything else it
    // could be read as part of that, so it is written again, fenced.
    if (origin && index > 0 && !follows && /^(?: {4}|\t)/.test(origin.source)) {
      origin = undefined;
    }
    // A fence left open ended the message when it was read. With a block after it now, it is
    // written again, closed.
    if (origin && index < doc.childCount - 1 && isOpenFence(origin.source)) {
      origin = undefined;
    }
    let text = origin
      ? origin.source
      : asTyped
        ? render(sendable(node), () => false)
        : brackets
          ? rewrite(write(node))
          : write(node).markdown;
    if (!origin && node.type.name === 'bullet_list') {
      // A list straight after another would be read as one list; a different marker keeps
      // them two.
      const next = doc.maybeChild(index + 1);
      const taken = [
        bulletOf(before?.node, before?.text ?? ''),
        bulletOf(next, (next && origins.get(next)?.source) ?? ''),
      ];
      const marker = ['-', '*', '+'].find((bullet) => !taken.includes(bullet));
      text = text.replace(/^- /gm, `${marker} `);
    }
    if (index === 0) {
      out = (origin?.lead ?? '') + text;
    } else if (origin && follows) {
      out += previous?.gap + text;
    } else if (text) {
      out = out ? `${trimEnd(out)}\n\n${text}` : text;
    }
    previous = origin;
    if (text) before = { node, text };
  });
  return previous?.next === null ? out + previous.gap : trimEnd(out);
}

/**
 * The document as markdown. A block read from markdown and not edited since is written as its
 * source; `fresh` names one to write from its content regardless.
 *
 * `literal` says whether a message is sent as typed rather than read as markdown (`/plain`, or
 * an edit of a message that was).
 * It is asked about the whole message, as the sender reads it; such a message is written
 * without backslashes.
 */
export function serializeMarkdown(
  doc: PMNode,
  fresh?: PMNode,
  literal: (text: string) => boolean = () => false,
): string {
  const typed = writeDocument(doc, fresh, true);
  if (literal(typed)) return typed;
  const markdown = writeDocument(doc, fresh, false);
  // The engine's block tokens carry the references the message defines. The label is written as
  // the engine reads it: anything wider rescans the message from every `[` that opens a line.
  const defines =
    /^ {0,3}\[(?:\\[\s\S]|[^[\]\\])+\]:/m.test(markdown) &&
    Object.keys((lexMarkdown(markdown) as { links?: object }).links ?? {})
      .length > 0;
  return defines ? writeDocument(doc, fresh, false, true) : markdown;
}

function rawBlock(source: string): PMNode {
  const body = trimEnd(source);
  return schema.node('raw_block', null, body ? schema.text(body) : []);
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
  if (!isTooLong(text) && !literal(text)) {
    try {
      const doc = readBlocks(text);
      if (doc && depthOf(doc) <= MAX_DEPTH) return doc;
    } catch (error) {
      // Thousands of nested quotes or lists overflow the stack, in the engine or here.
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return assemble([{ node: rawBlock(text), source: text, gap: '' }], '');
}

/** Whether reading the message could take long enough to notice. */
function isTooLong(text: string): boolean {
  return (
    text.length > MAX_RICH_LENGTH ||
    (text.match(FORMAT_START)?.length ?? 0) > MAX_FORMAT_STARTS
  );
}

function depthOf(node: PMNode): number {
  let deepest = 0;
  node.forEach((child) => (deepest = Math.max(deepest, depthOf(child))));
  return deepest + 1;
}

/** The message block by block, or null when it can only be shown as one literal block. */
function readBlocks(text: string): PMNode | null {
  const tokens = lexMarkdown(text);
  // The engine normalises some input (CRLF, whitespace-only lines) before it reads it; then
  // the tokens no longer add up to the source.
  if (
    tokens.length > MAX_RICH_PARTS ||
    tokens.map((token) => token.raw).join('') !== text
  ) {
    return null;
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
  let checked = 0;
  for (const part of parts) {
    if (part.node.type.name === 'raw_block') continue;
    if (checked <= MAX_CHECKED_LENGTH) {
      const rewritten = serializeMarkdown(doc, part.node);
      const isSource = rewritten === text;
      // Link definitions have every rewrite read once more, even one that changes nothing.
      if (!isSource || text.includes(']:')) checked += text.length;
      if (isSource || renderMarkdown(rewritten).html === rendered) continue;
    }
    part.node = rawBlock(part.source);
    demoted = true;
  }
  return demoted ? assemble(parts, lead) : doc;
}
