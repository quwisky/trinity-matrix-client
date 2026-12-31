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
 * Goes on the element around a {@link PagedList}, or around other content whose `items` and
 * `loading` say when it changes. When a change removes the control in it that has focus, such as
 * Load more, focus moves to the first new row (a button in an `<li>`, or an `<li>` with a
 * `tabindex`), or else to the row that took the place of a removed one, or the last one. Of rows
 * that replace the old ones, the first is new. A row that only moved keeps its focus.
 * Without such rows it moves to the element itself, which must then be focusable. Focus the user
 * moved elsewhere stays there.
 */
@Directive({ selector: '[trnKeepListFocus]' })
export class KeepListFocusDirective {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  readonly trnKeepListFocus = input.required<
    Pick<PagedList<unknown>, 'items' | 'loading'> &
      Partial<Pick<PagedList<unknown>, 'isReplacing'>>
  >();

  constructor() {
    let shown = 0;
    // Runs before the template updates, so a control about to be removed still has focus.
    effect(() => {
      const list = this.trnKeepListFocus();
      list.loading();
      const firstNew = shown;
      shown = list.isReplacing?.() ? 0 : list.items().length;
      const focused = this.document.activeElement;
      if (!this.host.contains(focused)) return;
      const oldRows = this.rows();
      const focusedRow = oldRows.findIndex((row) => row === focused);
      afterNextRender(
        () => this.restoreFocus(firstNew, focusedRow, oldRows[focusedRow]),
        { injector: this.injector },
      );
    });
  }

  /** `focusedRow` is -1 when focus was on something else in the list. */
  private restoreFocus(
    firstNew: number,
    focusedRow: number,
    focused: HTMLElement | undefined,
  ): void {
    const active = this.document.activeElement;
    // A browser can take a moment to drop focus from an element that lost its tabindex.
    const isLost =
      active === null ||
      active === this.document.body ||
      (active === this.host && !this.host.hasAttribute('tabindex'));
    if (!isLost) return;
    const rows = this.rows();
    (
      rows.find((row) => row === focused) ??
      rows[firstNew] ??
      rows[focusedRow] ??
      rows[rows.length - 1] ??
      this.host
    ).focus();
  }

  private rows(): HTMLElement[] {
    return [
      ...this.host.querySelectorAll<HTMLElement>('li button, li[tabindex]'),
    ];
  }
}
