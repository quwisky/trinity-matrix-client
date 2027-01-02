import {
  ElementRef,
  Injector,
  type Signal,
  type WritableSignal,
  afterNextRender,
  computed,
  inject,
  linkedSignal,
} from '@angular/core';
import { type GridCell, type GridLayout, findAgain } from './grid-layout';

const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]';

/**
 * The one Tab stop of a grid's cells, and focus, both kept through new layouts. Create it in the
 * injection context of the grid, whose cells carry `data-cell-index`.
 */
export class GridTabStop<T> {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  /** The cell last focused, found again in every new layout; null until the grid is used. */
  readonly cell: WritableSignal<GridCell<T> | null>;
  readonly index = computed(() => this.cell()?.index ?? 0);

  constructor(
    layout: Signal<GridLayout<T>>,
    keyOf: Signal<(item: T) => string>,
  ) {
    this.cell = linkedSignal<GridLayout<T>, GridCell<T> | null>({
      source: layout,
      computation: (next, previous) => {
        const cell = previous?.value;
        if (!cell) {
          return null;
        }
        const nearest = Math.min(cell.index, next.cells.length - 1);
        return findAgain(next, cell, keyOf()) ?? next.cells[nearest] ?? null;
      },
    });
  }

  /** Takes focus along, if the grid has it. */
  moveTo(cell: GridCell<T> | null): void {
    this.cell.set(cell);
    if (this.focusedInside()) {
      this.focus();
    }
  }

  /** After the next render, because the cell may not be drawn yet. */
  focus(): void {
    this.afterRender(() => this.focusNow());
  }

  /** Call it before cells are drawn, which can remove the focused one or blur it by moving it. */
  keepFocus(): void {
    const focused = this.focusedInside();
    if (!focused) {
      return;
    }
    this.afterRender(() => {
      if (this.focusedInside()) {
        return;
      }
      // Still there, so only moved. It may be the control beside a cell's button.
      if (focused.isConnected) {
        focused.focus({ preventScroll: true });
      }
      if (!this.focusedInside()) {
        this.focusNow();
      }
    });
  }

  private focusNow(): void {
    const box = this.host.querySelector(`[data-cell-index="${this.index()}"]`);
    const control = box?.querySelector<HTMLElement>(FOCUSABLE);
    control?.focus({ preventScroll: true });
  }

  private focusedInside(): HTMLElement | null {
    const focused = document.activeElement;
    return focused instanceof HTMLElement &&
      focused !== this.host &&
      this.host.contains(focused)
      ? focused
      : null;
  }

  private afterRender(action: () => void): void {
    afterNextRender(action, { injector: this.injector });
  }
}
