import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The label and value of a row on the profile page. Name the row with
 * `aria-labelledby="{rowId}-label {rowId}-value"`. A value that does not fit beside its label
 * takes a line of its own.
 */
@Component({
  selector: 'trn-profile-row-text',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-row-text.component.html',
  host: {
    class:
      'flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1 wrap-anywhere',
  },
})
export class ProfileRowTextComponent {
  readonly rowId = input.required<string>();
  readonly label = input.required<string>();
  readonly value = input.required<string>();
  /** Draws a presence dot before the value. */
  readonly dotClass = input<string>();
}
