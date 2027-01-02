/** What the picker asks of the tab it shows. */
export interface PickerTabContent {
  /** Back to the top, with no menu open. */
  reset(): void;
  pickFirstResult(): void;
  focusGrid(): void;
}
