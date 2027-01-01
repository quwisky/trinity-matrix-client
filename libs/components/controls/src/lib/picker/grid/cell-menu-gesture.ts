import { DestroyRef, inject } from '@angular/core';
import type { GridCell } from './grid-layout';

const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

/**
 * Turns a long press, a right click and the menu key into one call of `open` each, although
 * browsers also raise `contextmenu` after a long press and after the key.
 * Create it in an injection context. Trailing cells have no menu.
 */
export class CellMenuGesture<T> {
  private press: {
    readonly x: number;
    readonly y: number;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  /** What opened the menu, until the next gesture. */
  private openedBy: 'press' | 'key' | null = null;

  constructor(private readonly open: (item: T, cell: GridCell<T>) => void) {
    inject(DestroyRef).onDestroy(() => this.cancelPress());
  }

  onPointerDown(event: PointerEvent, cell: GridCell<T> | null): void {
    this.openedBy = null;
    this.cancelPress();
    if (!cell || event.pointerType === 'mouse' || !event.isPrimary) {
      return;
    }
    const { item } = cell;
    if (item === null) {
      return;
    }
    const timer = setTimeout(() => this.openFor(item, cell), LONG_PRESS_MS);
    this.press = { x: event.clientX, y: event.clientY, timer };
  }

  onPointerMove(event: PointerEvent): void {
    if (!this.press) {
      return;
    }
    const { x, y } = this.press;
    const travelled = Math.hypot(event.clientX - x, event.clientY - y);
    if (travelled > LONG_PRESS_SLOP_PX) {
      this.cancelPress();
    }
  }

  cancelPress(): void {
    clearTimeout(this.press?.timer);
    this.press = null;
  }

  onContextMenu(event: Event, cell: GridCell<T> | null): void {
    if (!cell || cell.item === null) {
      return;
    }
    event.preventDefault();
    if (this.openedBy === null) {
      this.openFor(cell.item, cell);
    }
  }

  /** Whether the key asked for the menu. */
  onKeydown(event: KeyboardEvent, cell: GridCell<T> | null): boolean {
    const isMenuKey =
      event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!isMenuKey || !cell || cell.item === null) {
      this.openedBy = null;
      return false;
    }
    event.preventDefault();
    if (!event.repeat) {
      this.openFor(cell.item, cell);
      this.openedBy = 'key';
    }
    return true;
  }

  /** Whether this click only ends the long press that opened the menu. */
  endsPress(): boolean {
    const endsPress = this.openedBy === 'press';
    this.openedBy = null;
    return endsPress;
  }

  private openFor(item: T, cell: GridCell<T>): void {
    if (this.press) {
      this.openedBy = 'press';
      this.cancelPress();
    }
    this.open(item, cell);
  }
}
