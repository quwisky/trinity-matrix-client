import {
  ChangeDetectionStrategy,
  Component,
  type ElementRef,
  input,
  linkedSignal,
  output,
  viewChildren,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnOverlaySurfaceDirective } from '@trinity/components/overlay';
import type { ImagePackImage } from '@trinity/data-access/media';
import { StickerImageComponent } from '../../sticker-image/sticker-image.component';

/** The stickers offered in place of a message that is one emoji. */
@Component({
  selector: 'trn-sticker-suggestions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TranslocoDirective,
    StickerImageComponent,
    TrnButton,
    TrnOverlaySurfaceDirective,
  ],
  templateUrl: './sticker-suggestions.component.html',
  host: {
    class: 'block w-[22rem] max-w-[calc(100vw-1rem)]',
    'data-testid': 'sticker-suggestions',
    // A press leaves focus, and a phone's keyboard, with the message box.
    '(mousedown)': '$event.preventDefault()',
    '(keydown.escape)': 'onEscape($event)',
    '(keydown.arrowDown)': 'onArrowDown($event)',
  },
})
export class StickerSuggestionsComponent {
  private readonly buttons =
    viewChildren<ElementRef<HTMLButtonElement>>('button');

  /** The sticker last focused, which is the one Tab stop among them. */
  protected readonly tabStop = linkedSignal({
    source: () => this.stickers(),
    computation: () => 0,
  });

  readonly emoji = input.required<string>();
  readonly stickers = input.required<readonly ImagePackImage[]>();
  readonly choose = output<ImagePackImage>();
  readonly hide = output<void>();
  /** Back to the message box, with the suggestions still showing. */
  readonly leave = output<void>();

  focusFirst(): void {
    this.focusSticker(0);
  }

  /** Stays where it is past either end. */
  protected onArrow(event: Event, target: number): void {
    event.preventDefault();
    this.focusSticker(target);
  }

  protected onArrowDown(event: Event): void {
    event.preventDefault();
    this.leave.emit();
  }

  /** Marked as handled, or the page would also close what is open beside the conversation. */
  protected onEscape(event: Event): void {
    event.preventDefault();
    this.hide.emit();
  }

  private focusSticker(index: number): void {
    this.buttons()[index]?.nativeElement.focus();
  }
}
