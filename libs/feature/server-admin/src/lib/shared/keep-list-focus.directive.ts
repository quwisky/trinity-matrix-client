import { DOCUMENT } from '@angular/common';
import {
  Directive,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  inject,
  input,
} from '@angular/core';
import type { PagedList } from './paged-list';

/**
 * Goes on the element around a {@link PagedList}, whose rows are buttons in `<li>`s. When a load
 * removes the control in it that has focus, such as Load more, focus moves to the first new row,
 * or to the element itself while there are no rows. Focus the user moved elsewhere stays there.
 */
@Directive({ selector: '[trnKeepListFocus]' })
export class KeepListFocusDirective {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  readonly trnKeepListFocus =
    input.required<Pick<PagedList<unknown>, 'items' | 'loading'>>();

  constructor() {
    let shown = 0;
    // Runs before the template updates, so a control about to be removed still has focus.
    effect(() => {
      const list = this.trnKeepListFocus();
      list.loading();
      const firstNew = shown;
      shown = list.items().length;
      if (!this.host.contains(this.document.activeElement)) return;
      afterNextRender(() => this.restoreFocus(firstNew), {
        injector: this.injector,
      });
    });
  }

  private restoreFocus(firstNew: number): void {
    const active = this.document.activeElement;
    // A browser can take a moment to drop focus from an element that lost its tabindex.
    const isLost =
      active === null ||
      active === this.document.body ||
      (active === this.host && !this.host.hasAttribute('tabindex'));
    if (!isLost) return;
    const rows = this.host.querySelectorAll<HTMLElement>('li button');
    (rows[firstNew] ?? rows[rows.length - 1] ?? this.host).focus();
  }
}
