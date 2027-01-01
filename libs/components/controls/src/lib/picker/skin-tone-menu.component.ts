import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { commonTranslator } from '@trinity/runtime/i18n';
import { type MenuPlace, placeMenu } from './place-menu';
import type { TrnSkinTone } from './trn-picker.model';

/**
 * The six skin tones of one emoji, over the nearest positioned ancestor and next to `anchor`.
 * It has focus while it is open and gives it back to `anchor`. Put it last in the template:
 * nothing else keeps it on top.
 */
@Component({
  selector: 'trn-skin-tone-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './skin-tone-menu.component.html',
  host: {
    class: 'contents',
    '(keydown)': 'onKeydown($event)',
    // The menu key and a long press also ask for the browser's menu, which would cover this one.
    '(contextmenu)': '$event.preventDefault()',
    // Focus stays on a tone when a press misses them all, or ends the long press that opened this.
    '(mousedown)': '$event.preventDefault()',
  },
})
export class SkinToneMenuComponent {
  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');
  /** The finger that opened the menu is lifted over the backdrop. */
  private isPressedBeside = false;

  protected readonly t = commonTranslator();
  protected readonly tones: readonly TrnSkinTone[] = [0, 1, 2, 3, 4, 5];
  protected readonly place = signal<MenuPlace | null>(null);

  /** The emoji in each tone, the default yellow first. */
  readonly options = input.required<readonly string[]>();
  readonly current = input.required<TrnSkinTone>();
  readonly label = input.required<string>();
  readonly anchor = input.required<HTMLElement>();

  /** With the chosen tone, or null without a choice. */
  readonly closed = output<TrnSkinTone | null>();

  constructor() {
    afterNextRender(() => {
      this.placeAtAnchor();
      this.buttons()[this.current()].focus({ preventScroll: true });
    });
  }

  protected onKeydown(event: KeyboardEvent): void {
    const buttons = this.buttons();
    const last = buttons.length - 1;
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        return this.focusOption(event, at === last ? 0 : at + 1);
      case 'ArrowLeft':
      case 'ArrowUp':
        return this.focusOption(event, at === 0 ? last : at - 1);
      case 'Home':
        return this.focusOption(event, 0);
      case 'End':
        return this.focusOption(event, last);
      case 'Escape':
        // Spent here: whatever holds the picker stays open.
        event.stopPropagation();
        event.preventDefault();
        return this.close(null);
      case 'Tab':
        // The browser moves on from the anchor.
        return this.close(null);
    }
  }

  protected onBackdropPress(): void {
    this.isPressedBeside = true;
  }

  protected onBackdropClick(): void {
    if (this.isPressedBeside) {
      this.close(null);
    }
  }

  protected close(tone: TrnSkinTone | null): void {
    this.anchor().focus({ preventScroll: true });
    this.closed.emit(tone);
  }

  private focusOption(event: KeyboardEvent, index: number): void {
    event.preventDefault();
    this.buttons()[index].focus();
  }

  private buttons(): HTMLButtonElement[] {
    return [...this.menu().nativeElement.querySelectorAll('button')];
  }

  private placeAtAnchor(): void {
    const menu = this.menu().nativeElement;
    const container = menu.offsetParent?.getBoundingClientRect();
    if (!container) {
      return;
    }
    const { left, top, width, height } = this.anchor().getBoundingClientRect();
    const anchor = {
      left: left - container.left,
      top: top - container.top,
      width,
      height,
    };
    this.place.set(
      placeMenu(anchor, menu.getBoundingClientRect(), container.width),
    );
  }
}
