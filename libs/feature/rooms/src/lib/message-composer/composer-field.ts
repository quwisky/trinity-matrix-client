import { type FormatAction } from '@trinity/util/matrix';

/** The toggle-type formats, and whether each is on. */
export type ActiveFormats = Readonly<Partial<Record<FormatAction, boolean>>>;

/** A selection in a field's text: `start === end` is a caret. */
export interface FieldSelection {
  readonly start: number;
  readonly end: number;
}

/**
 * The composer's text field, as the composer, its formatting and its three autocompletes use
 * it: text, selection, replace, format, focus. Offsets index {@link ComposerField.text}, which
 * is the markdown itself in the textarea and the visible text in the rich editor.
 */
export interface ComposerField {
  /** The text the offsets index. */
  text(): string;
  /** The selection, or a caret at the end of the text when the field isn't rendered. */
  selection(): FieldSelection;
  /** Select `text[start, end)` without moving focus. */
  select(start: number, end: number): void;
  focus(): void;
  /** Whether a slash command typed at the caret would be read as one when sent. */
  canStartCommand(): boolean;
  hasFocus(): boolean;
  /**
   * Whether each toggle-type format is on at the selection, or null when the field cannot
   * tell, as a markdown textarea cannot. An action that is not a toggle here has no entry.
   */
  activeFormats(): ActiveFormats | null;
  /** Apply a formatting action to the selection, and take focus. */
  format(action: FormatAction): void;
  /**
   * Carry a list or quote marker onto a new line at the caret. False when the field left the
   * text alone, and the newline is the browser's or the editor's own to insert.
   */
  continueList(): boolean;
  /** Put a markdown block above everything written, then the caret at the very end. */
  prepend(markdown: string): void;
  /** Replace `text[start, end)` with `insert`, then put the caret after it and take focus. */
  replaceRange(start: number, end: number, insert: string): void;
  /** Re-measure the field against its content. */
  autoGrow(): void;
  /** {@link autoGrow} once the DOM reflects the signals just written. */
  regrowAfterRender(): void;
  /** {@link focus} once the DOM reflects the signals just written. */
  focusAfterRender(): void;
}
