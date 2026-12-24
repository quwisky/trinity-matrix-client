import { type EditResult } from '@trinity/util/matrix';

/** A selection in a field's text: `start === end` is a caret. */
export interface FieldSelection {
  readonly start: number;
  readonly end: number;
}

/**
 * The composer's text field, as the composer, its formatting and its three autocompletes use
 * it: text, selection, replace, focus. Offsets index {@link ComposerField.text}.
 */
export interface ComposerField {
  /** The text the offsets index. */
  text(): string;
  /** The selection, or a caret at the end of the text when the field isn't rendered. */
  selection(): FieldSelection;
  /** Select `text[start, end)` without moving focus. */
  select(start: number, end: number): void;
  focus(): void;
  hasFocus(): boolean;
  /** Adopt an edit's whole text and selection, and take focus. */
  write(result: EditResult): void;
  /** Replace `text[start, end)` with `insert`, then put the caret after it and take focus. */
  replaceRange(start: number, end: number, insert: string): void;
  /** Re-measure the field against its content. */
  autoGrow(): void;
  /** {@link autoGrow} once the DOM reflects the signals just written. */
  regrowAfterRender(): void;
  /** {@link focus} once the DOM reflects the signals just written. */
  focusAfterRender(): void;
}
