import { afterNextRender, type Injector } from '@angular/core';
import { type Node as PMNode } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import { type EditorView } from 'prosemirror-view';
import { type FormatAction } from '@trinity/util/matrix';
import {
  type ActiveFormats,
  type ComposerField,
  type FieldSelection,
} from '../composer-field';
import {
  activeFormats,
  formatCommand,
  inFirstParagraph,
} from './rich-text-commands';

/** A document's text, and the document position of each offset into it. */
interface Projection {
  readonly text: string;
  /** `positions[offset]`, with one more entry for the end of the text. */
  readonly positions: readonly number[];
}

/**
 * The document as the plain text the autocompletes read: each text block's characters, a
 * newline for a line break and a newline between blocks.
 */
function project(doc: PMNode): Projection {
  let text = '';
  const positions: number[] = [];
  let end: number | null = null;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (end !== null) {
      positions.push(end);
      text += '\n';
    }
    node.forEach((child, offset) => {
      const at = pos + 1 + offset;
      const chars = child.isText ? (child.text ?? '') : '\n';
      for (let i = 0; i < chars.length; i++) positions.push(at + i);
      text += chars;
    });
    end = pos + 1 + node.content.size;
    return false;
  });
  positions.push(end ?? 0);
  return { text, positions };
}

/** The rich editor as the composer's text field. Offsets index its {@link project}ed text. */
export class RichTextField implements ComposerField {
  private projected: { doc: PMNode; projection: Projection } | null = null;

  constructor(
    private readonly view: EditorView,
    private readonly injector: Injector,
    /** Ask for an address and link the selection to it. */
    private readonly link: () => void,
    /** The link question is open; focus is there on the editor's behalf. */
    private readonly linking: () => boolean,
    private readonly read: (markdown: string) => PMNode,
  ) {}

  text(): string {
    return this.projection().text;
  }

  selection(): FieldSelection {
    const { from, to } = this.view.state.selection;
    return { start: this.offsetAt(from), end: this.offsetAt(to) };
  }

  select(start: number, end: number): void {
    const { state } = this.view;
    const selection = TextSelection.create(
      state.doc,
      this.posAt(start),
      this.posAt(end),
    );
    // Setting a selection drops the marks switched on at a caret for what is typed next, so
    // restoring the selection that is already there must not dispatch.
    if (state.selection.eq(selection)) return;
    this.view.dispatch(state.tr.setSelection(selection));
  }

  focus(): void {
    // Not while it asks for a link's address: the question has focus on the editor's behalf.
    if (!this.linking()) this.view.focus();
  }

  canStartCommand(): boolean {
    return inFirstParagraph(this.view.state);
  }

  hasFocus(): boolean {
    // Counted as focused while it asks for a link's address, so a caller restoring focus to
    // the field does not take it from that question.
    return this.view.hasFocus() || this.linking();
  }

  replaceRange(start: number, end: number, insert: string): void {
    const from = this.posAt(start);
    const to = this.posAt(end);
    const tr = insert
      ? this.view.state.tr.insertText(insert, from, to)
      : this.view.state.tr.delete(from, to);
    this.view.dispatch(
      tr.setSelection(TextSelection.create(tr.doc, from + insert.length)),
    );
    this.view.focus();
  }

  activeFormats(): ActiveFormats {
    return activeFormats(this.view.state);
  }

  format(action: FormatAction): void {
    if (action === 'link') {
      this.link();
      return;
    }
    formatCommand(action)(this.view.state, this.view.dispatch);
    this.view.focus();
  }

  /** The editor's own keymap continues lists. */
  continueList(): boolean {
    return false;
  }

  prepend(markdown: string): void {
    const { state } = this.view;
    const tr = state.tr.insert(0, this.read(markdown).content);
    this.view.dispatch(
      tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView(),
    );
    this.view.focus();
  }

  /** The editor is a block that grows with its content. */
  autoGrow(): void {
    // Nothing to measure.
  }

  regrowAfterRender(): void {
    // Nothing to measure.
  }

  focusAfterRender(): void {
    afterNextRender(() => this.focus(), { injector: this.injector });
  }

  private projection(): Projection {
    const { doc } = this.view.state;
    if (this.projected?.doc !== doc) {
      this.projected = { doc, projection: project(doc) };
    }
    return this.projected.projection;
  }

  private posAt(offset: number): number {
    const { positions } = this.projection();
    return positions[Math.max(0, Math.min(offset, positions.length - 1))];
  }

  private offsetAt(pos: number): number {
    const { positions } = this.projection();
    const offset = positions.findIndex((at) => at >= pos);
    return offset === -1 ? positions.length - 1 : offset;
  }
}
