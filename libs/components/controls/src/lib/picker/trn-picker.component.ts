import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  contentChild,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TrnIconComponent } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { isImeKeydown, matchesQuery } from '@trinity/util/ui';
import { TrnButton } from '../button/trn-button';
import { TrnInput } from '../input/trn-input';
import { TrnTabsImports } from '../tabs/trn-tabs-imports';
import { SkinToneMenuComponent } from './skin-tone-menu.component';
import { EmojiTabComponent } from './tabs/emoji-tab.component';
import { GifTabComponent } from './tabs/gif-tab.component';
import type { PickerTabContent } from './tabs/picker-tab-content';
import { StickerTabComponent } from './tabs/sticker-tab.component';
import {
  TrnPickerAddTemplate,
  TrnPickerGifTemplate,
  TrnPickerImageTemplate,
  TrnPickerStickerActionsTemplate,
} from './trn-picker-templates';
import type {
  TrnGif,
  TrnGifSource,
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnPickerTab,
  TrnRecentEmoji,
  TrnSkinTone,
} from './trn-picker.model';

const HAND_TONES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];

/**
 * Picks emoji, the host's own images included, stickers and GIFs, each on a tab of its
 * own with one search field for all. It draws no frame and no role: the surface around it does, and
 * names itself. That surface also sees every Escape but the one that closes the tone menu.
 */
@Component({
  selector: 'trn-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    EmojiTabComponent,
    GifTabComponent,
    NgTemplateOutlet,
    SkinToneMenuComponent,
    StickerTabComponent,
    TrnButton,
    TrnIconComponent,
    TrnInput,
    TrnTabsImports,
  ],
  templateUrl: './trn-picker.component.html',
  host: {
    // The tone menu is placed within it.
    class:
      'relative flex min-h-0 flex-col text-[var(--trinity-text-bright)] data-[layout=sheet]:flex-auto data-[layout=panel]:[container-type:size] data-[layout=panel]:h-[min(27.5rem,calc(100dvh-var(--trinity-title-row-inset,0px)-1rem-var(--trinity-keyboard-shrink,0px)))] data-[layout=panel]:w-[min(22rem,calc(100vw-1rem))] data-[layout=panel]:max-w-full',
    '[attr.id]': 'pickerId()',
    '[attr.data-layout]': 'layout()',
    'data-testid': 'emoji-picker',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class TrnPickerComponent<
  I extends TrnPickerImage,
  G extends TrnGif = TrnGif,
> {
  private readonly injector = inject(Injector);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly field =
    viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly hand = viewChild.required<ElementRef<HTMLElement>>('hand');
  private readonly emojiTab = viewChild(EmojiTabComponent<I>);
  /** The one tab that is in the page. */
  private readonly content = viewChild.required<PickerTabContent>('content');

  protected readonly t = commonTranslator();
  protected readonly query = signal('');
  protected readonly isToneMenuOpen = signal(false);
  protected readonly handTones = HAND_TONES;

  /** Host id, for a trigger's `aria-controls`. */
  readonly pickerId = input<string | null>(null);
  /** A card of a fixed size, or the host's whole size with finger-sized cells. */
  readonly layout = input<'panel' | 'sheet'>('panel');
  /** The latest first, unfiltered: entries the picker cannot show are left out. */
  readonly recent = input<readonly TrnRecentEmoji[]>([]);
  readonly customEmoji = input<TrnPickerImageGroup<I> | null>(null);
  /** Null hides the tab. */
  readonly stickers = input<readonly TrnPickerImageGroup<I>[] | null>(null);
  /** Null hides the tab. */
  readonly gifs = input<TrnGifSource<G> | null>(null);
  /** A chosen GIF is being fetched: no other is taken. */
  readonly busy = input(false);
  /** Kept while the tab is hidden: Emoji is shown instead until it returns. */
  readonly tab = model<TrnPickerTab>('emoji');
  readonly skinTone = model<TrnSkinTone>(0);
  /** Counts the times a kept picker has been shown; a change starts it afresh. */
  readonly shown = input(0);

  readonly picked = output<TrnPick<I, G>>();
  /** Escape with nothing left to close inside. */
  readonly dismiss = output<void>();

  protected readonly imageTemplate = contentChild(TrnPickerImageTemplate);
  protected readonly addTemplate = contentChild(TrnPickerAddTemplate);
  protected readonly gifTemplate = contentChild(TrnPickerGifTemplate);
  protected readonly stickerActions = contentChild(
    TrnPickerStickerActionsTemplate,
  );

  protected readonly tabs = computed<readonly TrnPickerTab[]>(
    () => [
      'emoji',
      ...(this.stickers() ? (['sticker'] as const) : []),
      ...(this.gifs() ? (['gif'] as const) : []),
    ],
    { equal: (a, b) => a.join() === b.join() },
  );
  protected readonly shownTab = computed<TrnPickerTab>(() =>
    this.tabs().includes(this.tab()) ? this.tab() : 'emoji',
  );
  protected readonly searchLabel = computed(() => {
    switch (this.shownTab()) {
      case 'emoji':
        return this.t('components.picker.searchEmoji');
      case 'sticker':
        return this.t('components.picker.searchStickers');
      case 'gif':
        return this.gifs()?.searchLabel() ?? '';
    }
  });

  protected readonly toneLabel = computed(
    () =>
      `${this.t('components.picker.skinTone')}: ${this.t(`components.picker.tone.${this.skinTone()}`)}`,
  );

  constructor() {
    effect(() => {
      this.shown();
      untracked(() => this.startAfresh());
    });
    // With each start, as an earlier load may have failed, and once the tab is first chosen.
    effect(() => {
      this.shown();
      const emojiTab = this.emojiTab();
      untracked(() => void emojiTab?.load());
    });
    // Runs before the tabs are drawn, which can remove what has focus.
    effect(() => {
      this.tabs();
      untracked(() => this.keepFocus());
    });
  }

  protected onInput(event: Event): void {
    this.search((event.target as HTMLInputElement).value);
  }

  protected onEscape(event: Event): void {
    if (!isImeKeydown(event)) {
      this.dismiss.emit();
    }
  }

  protected onFieldKeydown(event: KeyboardEvent): void {
    if (isImeKeydown(event)) {
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      // The tab may still hold the results of an earlier text, and a pick is sent at once.
      this.changeDetector.detectChanges();
      this.content().pickFirstResult();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.content().focusGrid();
    }
  }

  protected chooseTab(value: string | undefined): void {
    const tab = this.tabs().find((candidate) => candidate === value);
    if (tab) {
      this.tab.set(tab);
    }
  }

  /**
   * Keyboard users keep their place in the row: Enter and Space choose a tab without a click,
   * and a click made by assistive technology has no `detail`.
   */
  protected onTabClick(event: MouseEvent): void {
    if (event.detail > 0) {
      this.focusFieldWithMouse();
    }
  }

  protected clearSearch(): void {
    this.search('');
    this.focusField();
  }

  protected closeToneMenu(tone: TrnSkinTone | null): void {
    this.isToneMenuOpen.set(false);
    if (tone !== null) {
      this.skinTone.set(tone);
    }
  }

  /** Focus first: the grid would keep it with the button that goes away. */
  protected searchFor(word: string): void {
    this.restoreFocus();
    this.search(word);
  }

  private search(text: string): void {
    this.query.set(text);
    this.content().reset();
  }

  private startAfresh(): void {
    this.query.set('');
    this.isToneMenuOpen.set(false);
    afterNextRender(
      () => {
        this.content().reset();
        this.focusFieldWithMouse();
      },
      { injector: this.injector },
    );
  }

  private keepFocus(): void {
    if (!this.host.contains(document.activeElement)) {
      return;
    }
    afterNextRender(
      () => {
        if (document.activeElement === document.body) {
          this.restoreFocus();
        }
      },
      { injector: this.injector },
    );
  }

  protected restoreFocus(): void {
    if (matchesQuery('(pointer: fine)')) {
      this.focusField();
      return;
    }
    const selectedTab = this.host.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    (selectedTab ?? this.hand().nativeElement).focus();
  }

  /** On a touch screen focus would open the keyboard over the picker. */
  private focusFieldWithMouse(): void {
    if (matchesQuery('(pointer: fine)')) {
      this.focusField();
    }
  }

  private focusField(): void {
    this.field().nativeElement.focus();
  }
}
