import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  ElementRef,
  Injectable,
  Injector,
  type Signal,
  afterNextRender,
  effect,
  inject,
  untracked,
} from '@angular/core';

/**
 * Gives focus back after a sheet or prompt, keeps it on a moved row, and scrolls a message into
 * view. Provide it on the page.
 */
@Injectable()
export class PageFocus {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /**
   * Keep focus on a row, known by the id in its `attribute`, when a change of `list` moves it.
   * Call it in an injection context: it follows for as long as that lives.
   */
  followRow(list: Signal<unknown>, attribute: string): void {
    // Runs before the list re-renders, which drops the row of an item that leaves its group.
    effect(() => {
      list();
      const focused = this.document.activeElement
        ?.closest(`[${attribute}]`)
        ?.getAttribute(attribute);
      if (focused) {
        untracked(() => this.focusRowBy(attribute, focused));
      }
    });
  }

  /** Give lost focus back to the row with that id, or to the page's heading once it has none. */
  focusRowBy(attribute: string, id: string): void {
    this.restoreFocus(() => {
      const rows = this.host.nativeElement.querySelectorAll<HTMLElement>(
        `[${attribute}]`,
      );
      return [...rows].find((row) => row.getAttribute(attribute) === id);
    });
  }

  /** Give lost focus to what `find` returns after the next render, or to the page's heading. */
  restoreFocus(find: () => HTMLElement | undefined): void {
    if (this.destroyRef.destroyed) {
      return;
    }
    afterNextRender(
      () => {
        if (this.document.activeElement === this.document.body) {
          const found = find();
          (found?.isConnected ? found : this.pageHeading())?.focus();
        }
      },
      { injector: this.injector },
    );
  }

  /** Scroll to what `find` returns after the next render, and after focus moved in it. */
  scrollIntoView(find: () => HTMLElement | undefined): void {
    afterNextRender(
      { read: () => find()?.scrollIntoView({ block: 'nearest' }) },
      { injector: this.injector },
    );
  }

  private pageHeading(): HTMLElement | null | undefined {
    return this.host.nativeElement
      .closest('section[aria-label]')
      ?.querySelector<HTMLElement>('h1[tabindex="-1"]');
  }
}
