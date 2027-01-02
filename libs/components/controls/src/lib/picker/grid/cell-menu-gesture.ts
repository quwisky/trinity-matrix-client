import { DestroyRef, inject } from '@angular/core';

const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

/**
 * Turns a long press, a right click and the menu key into one call of `open` each, although
 * browsers also raise `contextmenu` after a long press and after the key. `open` gets the
 * button of the cell, and returns false when that has no menu: a click then follows as usual.
 * Create it in an injection context.
 */
export class CellMenuGesture {
  private press: {
    readonly x: number;
    readonly y: number;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  /** What opened the menu, until the next gesture. */
  private openedBy: 'press' | 'key' | null = null;

  constructor(private readonly open: (button: HTMLElement) => boolean) {
    inject(DestroyRef).onDestroy(() => this.cancelPress());
  }

  onPointerDown(event: PointerEvent, button: HTMLElement | null): void {
    this.openedBy = null;
    this.cancelPress();
    if (!button || event.pointerType === 'mouse' || !event.isPrimary) {
      return;
    }
    const timer = setTimeout(() => this.openFor(button), LONG_PRESS_MS);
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

  onContextMenu(event: Event, button: HTMLElement | null): void {
    if (!button) {
      return;
    }
    event.preventDefault();
    if (this.openedBy === null) {
      this.openFor(button);
    }
  }

  /** Whether the key asked for the menu. */
  onKeydown(event: KeyboardEvent, button: HTMLElement | null): boolean {
    const isMenuKey =
      event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    if (!isMenuKey || !button) {
      this.openedBy = null;
      return false;
    }
    event.preventDefault();
    if (!event.repeat) {
      this.openFor(button);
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

  private openFor(button: HTMLElement): void {
    const isPress = this.press !== null;
    this.cancelPress();
    if (this.open(button) && isPress) {
      this.openedBy = 'press';
    }
  }
}
