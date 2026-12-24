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
import { richTextSchema as schema } from './rich-text-schema';

/** Typed by name: the schema's own maps are index signatures. */
const nodes = schema.nodes as Record<
  | 'paragraph'
  | 'blockquote'
  | 'code_block'
  | 'bullet_list'
  | 'ordered_list'
  | 'list_item',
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
 * Enter on the blank last line of a code block leaves the block. Without it a phone, which has
 * no Ctrl+Enter, could never write below a code block that ends the message.
 */
const leaveCodeOnBlankLine: Command = (state, dispatch) => {
  const { $head, empty } = state.selection;
  const block = $head.parent;
  if (
    !empty ||
    !block.type.spec.code ||
    $head.parentOffset !== block.content.size ||
    !block.textContent.endsWith('\n')
  ) {
    return false;
  }
  if (dispatch) {
    const tr = state.tr.delete($head.pos - 1, $head.pos);
    const after = tr.mapping.map($head.after());
    tr.insert(after, nodes.paragraph.create());
    dispatch(
      tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView(),
    );
  }
  return true;
};

const newline = chainCommands(
  leaveCodeOnBlankLine,
  newlineInCode,
  splitListItem(nodes.list_item),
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

/** The command a toolbar action or formatting chord runs on the current selection. */
export function formatCommand(action: Exclude<FormatAction, 'link'>): Command {
  return (state, dispatch, view) =>
    FORMAT_COMMANDS[action](state)(state, dispatch, view);
}

/** Link the selection to `href`, or remove its link when `href` is null. */
export function linkCommand(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (empty) return false;
    dispatch?.(
      href
        ? state.tr.addMark(from, to, marks.link.create({ href }))
        : state.tr.removeMark(from, to, marks.link),
    );
    return true;
  };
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
          /^(\d+)\.\s$/,
          nodes.ordered_list,
          (match) => ({ order: Number(match[1]) }),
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
