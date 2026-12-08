import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import {
  trnPageHeaderRecipe,
  trnPageHeaderTitleRecipe,
  type TrnPageHeaderLayout,
  type TrnPageHeaderVariant,
} from './trn-page-header-recipe';

export type {
  TrnPageHeaderLayout,
  TrnPageHeaderVariant,
} from './trn-page-header-recipe';

/**
 * The shared routed-page header shell: exactly one native `<header>` and one `<h1>`. `layout`
 * sets the geometry (`page`, the default, or the tighter `toolbar`) and `variant` the surface,
 * independently. Neither layout pads the top safe area: the application frame does, above every
 * routed page.
 *
 * Everything caller-specific is projected, so this shell imports nothing from helm or the
 * feature libs. The shell always renders the `<h1>` (the `title` string, else the
 * `[trnHeaderTitle]` slot), so projected title content must stay heading-free (inline spans and
 * icons only).
 */
@Component({
  selector: 'trn-page-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // display:contents: the rendered <header> is the real flex child of the page column.
  host: { class: 'contents' },
  templateUrl: './page-header.component.html',
})
export class PageHeaderComponent {
  /** Semantic treatment. */
  readonly variant = input<TrnPageHeaderVariant>('neutral');

  /** Standard routed-page geometry or compact toolbar geometry. */
  readonly layout = input<TrnPageHeaderLayout>('page');

  /** Plain-text title. Omit to project a complex title into `[trnHeaderTitle]`. */
  readonly title = input<string>();

  /** The recipe targets the rendered native header, not the box-less host. */
  protected readonly headerClass = computed(() =>
    trnPageHeaderRecipe(this.variant(), this.layout()),
  );

  /**
   * The accent variant paints the attention surface in both layouts (its fill outranks the
   * toolbar background), so it declares that context: `trnBtn` reads
   * `data-trn-surface="attention"` and inverts its solid fill, which would match the header.
   */
  protected readonly surface = computed(() =>
    this.variant() === 'accent' ? 'attention' : null,
  );

  /** Classes for the single `<h1>`; the toolbar recipe is a flex row that truncates the title. */
  protected readonly titleClass = computed(() =>
    trnPageHeaderTitleRecipe(this.layout()),
  );
}
