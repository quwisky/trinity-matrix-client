import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';

/**
 * What a row shows, inside `trnInsetRow` or `trnInsetStaticRow`. More lines below the label can be
 * projected. A value that does not fit beside its label takes a line of its own.
 */
@Component({
  selector: 'trn-inset-row-content',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './trn-inset-row-content.component.html',
  host: {
    class:
      'flex min-w-0 flex-1 items-center gap-[min(1rem,16px)] wrap-anywhere',
  },
  imports: [NgTemplateOutlet, TrnIconComponent],
})
export class TrnInsetRowContentComponent {
  protected idOf(part: 'label' | 'value' | 'hint'): string | null {
    const rowId = this.rowId();
    return rowId ? `${rowId}-${part}` : null;
  }

  readonly label = input.required<string>();
  readonly icon = input<TrnIconName>();
  /** A muted second line. */
  readonly hint = input<string | null>(null);
  readonly value = input<string | null>(null);
  /** Colours the value when it needs attention. */
  readonly valueClass = input<string>();
  /** Draws a coloured dot, before the value or, without one, before the label. */
  readonly dotClass = input<string>();
  /** The icon at the end; `chevron-right` turns round in right-to-left text, `check` is accented. */
  readonly trailing = input<TrnIconName>();
  /**
   * Gives the texts the ids `{rowId}-label`, `{rowId}-value` and `{rowId}-hint`, and keeps the hint
   * out of the row's name. Point the row's `aria-labelledby` and `aria-describedby` at them. A
   * static row with a hint leaves `rowId` out, because nothing would read the hint there.
   */
  readonly rowId = input<string>();
}
