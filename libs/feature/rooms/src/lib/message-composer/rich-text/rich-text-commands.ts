import {
  baseKeymap,
  chainCommands,
  createParagraphNear,
  lift,
  liftEmptyBlock,
  newlineInCode,
  setBlockType,
  splitBlock,
  toggleMark,
  wrapIn,
} from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import {
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { type MarkType, type NodeType } from 'prosemirror-model';
import {
  liftListItem,
  sinkListItem,
  splitListItem,
  wrapInList,
} from 'prosemirror-schema-list';
import {
  type Command,
  type EditorState,
  type Plugin,
  TextSelection,
} from 'prosemirror-state';
import { type FormatAction } from '@trinity/util/matrix';
import { listStart, richTextSchema as schema } from './rich-text-schema';

/** Typed by name: the schema's own maps are index signatures. */
const nodes = schema.nodes as Record<
  | 'paragraph'
  | 'blockquote'
  | 'code_block'
  | 'bullet_list'
  | 'ordered_list'
  | 'list_item'
  | 'hard_break',
  NodeType
>;
const marks = schema.marks as Record<
  'strong' | 'em' | 'strike' | 'code' | 'link',
  MarkType
>;

/** The transaction meta that marks an undo or redo. */
export const HISTORY_STEP = 'trinityHistoryStep';

const historyStep =
  (command: Command): Command =>
  (state, dispatch, view) =>
    command(
      state,
      dispatch && ((tr) => dispatch(tr.setMeta(HISTORY_STEP, true))),
      view,
    );

function isInside(state: EditorState, ...types: NodeType[]): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if (types.includes($from.node(depth).type)) return true;
  }
  return false;
}

/**
 * Enter after two blank lines at the end of a code block leaves the block. Without it a phone,
 * which has no Ctrl+Enter, could never write below a code block that ends the message.
 */
const leaveCodeOnBlankLine: Command = (state, dispatch) => {
  const { $head, empty } = state.selection;
  const block = $head.parent;
  if (
    !empty ||
    !block.type.spec.code ||
    $head.parentOffset !== block.content.size ||
    !block.textContent.endsWith('\n\n')
  ) {
    return false;
  }
  if (dispatch) {
    const tr = state.tr.delete($head.pos - 2, $head.pos);
    const after = tr.mapping.map($head.after());
    tr.insert(after, nodes.paragraph.create());
    dispatch(
      tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView(),
    );
  }
  return true;
};

/**
 * Enter in a paragraph is a line break, as a newline is in the markdown box; a second one
 * starts a new paragraph, or leaves the quote. It never makes an empty line a message cannot
 * carry: at the start of a paragraph it does nothing.
 */
const breakLine: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const block = $from.parent;
  const outer = $from.node($from.depth - 1);
  if (block.type !== nodes.paragraph || outer.type === nodes.list_item) {
    return false;
  }
  // An empty paragraph in a quote is left to the commands that lift it out.
  if (block.childCount === 0) return $from.depth === 1;
  if (empty && $from.parentOffset === 0) return true;
  if (!dispatch) return true;
  const tr = state.tr;
  if (!empty || $from.nodeBefore?.isText) {
    tr.replaceSelectionWith(nodes.hard_break.create());
  } else if ($from.depth > 1 && $from.parentOffset === block.content.size) {
    const after = $from.after(1);
    tr.insert(after, nodes.paragraph.create())
      .setSelection(TextSelection.create(tr.doc, after + 1))
      .delete($from.pos - 1, $from.pos);
  } else {
    tr.delete($from.pos - 1, $from.pos).split($from.pos - 1);
  }
  dispatch(tr.scrollIntoView());
  return true;
};

const newline = chainCommands(
  leaveCodeOnBlankLine,
  newlineInCode,
  splitListItem(nodes.list_item),
  breakLine,
  createParagraphNear,
  liftEmptyBlock,
  splitBlock,
);

const FORMAT_COMMANDS: Record<
  Exclude<FormatAction, 'link'>,
  (state: EditorState) => Command
> = {
  bold: () => toggleMark(marks.strong),
  italic: () => toggleMark(marks.em),
  strike: () => toggleMark(marks.strike),
  code: () => toggleMark(marks.code),
  codeblock: (state) =>
    setBlockType(
      isInside(state, nodes.code_block) ? nodes.paragraph : nodes.code_block,
    ),
  quote: (state) =>
    isInside(state, nodes.blockquote) ? lift : wrapIn(nodes.blockquote),
  list: (state) =>
    isInside(state, nodes.bullet_list, nodes.ordered_list)
      ? liftListItem(nodes.list_item)
      : wrapInList(nodes.bullet_list),
  // Rich mode has no task boxes (they stay literal), so the action makes a plain list.
  tasklist: (state) => FORMAT_COMMANDS.list(state),
};

function hasMark(state: EditorState, type: MarkType): boolean {
  const { from, to, $from, empty } = state.selection;
  return empty
    ? !!type.isInSet(state.storedMarks ?? $from.marks())
    : state.doc.rangeHasMark(from, to, type);
}

/**
 * Whether each format {@link formatCommand} would take off again is on at the selection. Link
 * and task list have no entry: one asks for an address, the other makes a plain list.
 */
export function activeFormats(
  state: EditorState,
): Partial<Record<FormatAction, boolean>> {
  return {
    bold: hasMark(state, marks.strong),
    italic: hasMark(state, marks.em),
    strike: hasMark(state, marks.strike),
    code: hasMark(state, marks.code),
    codeblock: isInside(state, nodes.code_block),
    quote: isInside(state, nodes.blockquote),
    list: isInside(state, nodes.bullet_list, nodes.ordered_list),
  };
}

/** The command a toolbar action or formatting chord runs on the current selection. */
export function formatCommand(action: Exclude<FormatAction, 'link'>): Command {
  return (state, dispatch, view) =>
    FORMAT_COMMANDS[action](state)(state, dispatch, view);
}

/**
 * Link the selection to `href`, or remove its link when `href` is null. With nothing selected
 * the address is inserted as the link's text.
 */
export function linkCommand(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty && !href) return false;
    const link = href && marks.link.create({ href });
    dispatch?.(
      !link
        ? state.tr.removeMark(from, to, marks.link)
        : empty
          ? state.tr.replaceSelectionWith(schema.text(href, [link]), false)
          : state.tr.addMark(from, to, link),
    );
    return true;
  };
}

/** Whether the caret is where a slash command can start: the message's first paragraph. */
export function inFirstParagraph(state: EditorState): boolean {
  const { $from } = state.selection;
  return (
    $from.depth === 1 &&
    $from.index(0) === 0 &&
    $from.parent.type === nodes.paragraph
  );
}

/** The address the selection links to, or null. */
export function linkAt(state: EditorState): string | null {
  const { from, to } = state.selection;
  let href: string | null = null;
  state.doc.nodesBetween(from, to, (node) => {
    href ??= (marks.link.isInSet(node.marks)?.attrs['href'] as string) ?? null;
  });
  return href;
}

/**
 * History, the markdown shortcuts that start a block (`- `, `1. `, `> `, three backticks) and
 * the keys. Enter is bound here for a phone, where it is a newline; on a keyboard the composer
 * takes the unmodified Enter first, to send.
 */
export function richTextPlugins(): Plugin[] {
  return [
    history(),
    inputRules({
      rules: [
        wrappingInputRule(/^\s*>\s$/, nodes.blockquote),
        wrappingInputRule(/^\s*[-+*]\s$/, nodes.bullet_list),
        wrappingInputRule(
          /^(\d{1,9})\.\s$/,
          nodes.ordered_list,
          (match) => ({ order: listStart(match[1], 1) }),
          (match, node) =>
            node.childCount + Number(node.attrs['order']) === Number(match[1]),
        ),
        textblockTypeInputRule(/^```$/, nodes.code_block),
      ],
    }),
    keymap({
      'Mod-z': historyStep(undo),
      'Mod-y': historyStep(redo),
      'Shift-Mod-z': historyStep(redo),
      Backspace: undoInputRule,
      Enter: newline,
      'Shift-Enter': newline,
      // Only inside a list, where there is a level to move to; elsewhere Tab moves focus.
      Tab: sinkListItem(nodes.list_item),
      'Shift-Tab': liftListItem(nodes.list_item),
    }),
    keymap(baseKeymap),
  ];
}
