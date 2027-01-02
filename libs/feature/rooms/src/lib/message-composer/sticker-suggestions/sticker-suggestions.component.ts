import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnOverlaySurfaceDirective } from '@trinity/components/overlay';
import type { ImagePackImage } from '@trinity/data-access/media';
import { mediaQuerySignal } from '@trinity/util/ui';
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
    class:
      'block w-[22rem] pb-2 max-w-[calc(100vw-2*var(--trinity-density-composer-padding-inline))]',
    'data-testid': 'sticker-suggestions',
    // A press leaves focus, and a phone's keyboard, with the message box.
    '(mousedown)': '$event.preventDefault()',
    '(keydown.escape)': 'onEscape($event)',
    '(keydown.arrowDown)': 'onLeave($event)',
  },
})
export class StickerSuggestionsComponent {
  private readonly injector = inject(Injector);
  private readonly buttons =
    viewChildren<ElementRef<HTMLButtonElement>>('button');
  private isRedrawing = false;

  protected readonly hasCoarsePointer = mediaQuerySignal(
    '(pointer: coarse)',
    inject(DestroyRef),
  );
  protected readonly lastFocused = signal<string | null>(null);
  /** The sticker last focused, or the first: the one Tab stop among them. */
  protected readonly tabStop = computed(() => {
    const index = this.stickers().findIndex(
      (sticker) => this.keyOf(sticker) === this.lastFocused(),
    );
    return Math.max(0, index);
  });

  readonly emoji = input.required<string>();
  readonly stickers = input.required<readonly ImagePackImage[]>();
  readonly choose = output<ImagePackImage>();
  readonly hide = output<void>();
  /** Back to the message box, with the suggestions still showing. */
  readonly leave = output<void>();

  constructor() {
    effect(() => {
      const keys = this.stickers().map((sticker) => this.keyOf(sticker));
      untracked(() => this.keepFocus(keys));
    });
  }

  focusFirst(): void {
    this.focusSticker(0);
  }

  /** Moving the focused sticker takes its focus, which then does not leave the list. */
  protected onFocusOut(event: Event): void {
    if (this.isRedrawing) event.stopPropagation();
  }

  protected keyOf({ packId, shortcode }: ImagePackImage): string {
    return `${packId}/${shortcode}`;
  }

  /** Stays where it is past either end. */
  protected onArrow(event: Event, target: number): void {
    event.preventDefault();
    this.focusSticker(target);
  }

  /** Tab too: the list stands at the end of the page, so it would leave that. */
  protected onLeave(event: Event): void {
    event.preventDefault();
    this.leave.emit();
  }

  /** Marked as handled, or the page would also close what is open beside the conversation. */
  protected onEscape(event: Event): void {
    event.preventDefault();
    this.hide.emit();
  }

  /** Runs before the list redraws: removing or moving a focused button drops focus to <body>. */
  private keepFocus(keys: readonly string[]): void {
    const focused = this.buttons()
      .map(({ nativeElement }) => nativeElement)
      .find((button) => button === document.activeElement);
    if (!focused) return;
    if (!keys.includes(this.lastFocused() ?? '')) {
      this.leave.emit();
      return;
    }
    this.isRedrawing = true;
    afterNextRender(
      () => {
        this.isRedrawing = false;
        focused.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  private focusSticker(index: number): void {
    this.buttons()[index]?.nativeElement.focus();
  }
}
