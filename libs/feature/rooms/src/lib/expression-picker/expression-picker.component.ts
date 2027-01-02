import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  TrnPickerAddTemplate,
  TrnPickerComponent,
  TrnPickerImageTemplate,
  TrnTabsImports,
  type TrnPick,
  type TrnPickerImageGroup,
  type TrnSkinTone,
} from '@trinity/components/controls';
import {
  TrnAnchoredOverlayDirective,
  TrnOverlaySurfaceDirective,
} from '@trinity/components/overlay';
import { type GifResult } from '@trinity/data-access/gif';
import {
  PERSONAL_IMAGE_PACK_ID,
  RecentEmojiService,
  SHORTCODE_PATTERN,
  type ImagePack,
  type ImagePackImage,
} from '@trinity/data-access/media';
import {
  COMPOSER_EXPRESSION_TABS,
  ComposerExpressionTabPreference,
  EmojiSkinTonePreference,
  type ComposerExpressionTab,
} from '@trinity/data-access/timeline';
import { GifPickerComponent } from '../gif-picker/gif-picker.component';
import { AddImagesTileComponent } from '../shared/add-images-tile/add-images-tile.component';
import { AddToMyEmojiService } from '../shared/add-to-my-emoji.service';
import { roomsTranslator } from '../shared/rooms-translator';
import { StickerImageComponent } from '../sticker-image/sticker-image.component';
import { StickerPickerComponent } from '../sticker-picker/sticker-picker.component';

/**
 * The composer's one panel for GIFs, stickers and emoji, each on its own tab.
 *
 * One surface: as a popover it draws one overlay card (tabs as header, the active picker
 * inside with no card of its own); in a bottom sheet the sheet is the only surface.
 *
 * Only usable tabs are offered; with Emoji alone there is no tab bar. The tabs use MANUAL
 * activation: the pickers move focus into their search field when they appear (Emoji only
 * with a mouse), so automatic activation would take it off the tab row.
 *
 * The composer owns whether it is open and what each pick does; the panel owns which tab
 * shows, remembered per device through {@link ComposerExpressionTabPreference}.
 */
@Component({
  selector: 'trn-expression-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    AddImagesTileComponent,
    GifPickerComponent,
    NgTemplateOutlet,
    StickerImageComponent,
    StickerPickerComponent,
    TrnOverlaySurfaceDirective,
    TrnPickerAddTemplate,
    TrnPickerComponent,
    TrnPickerImageTemplate,
    TrnTabsImports,
  ],
  templateUrl: './expression-picker.component.html',
  host: {
    class: 'flex flex-col items-stretch',
    // Popover: the emoji picker's width, so every tab has the same one, clamped to the
    // viewport less the overlay's 8px margins. Sheet: full width.
    '[style.width]': "presentation() === 'sheet' ? '100%' : '22rem'",
    '[style.max-width]':
      "presentation() === 'sheet' ? null : 'calc(100vw - 1rem)'",
    // A sheet: a flex column from the body down to the emoji list, so the list shrinks to
    // fit a sheet capped below its content (a phone held sideways) instead of the sheet
    // scrolling around it. The emoji picker's sheet layout carries it on inside.
    '[class.flex-1]': "presentation() === 'sheet'",
    '[class.min-h-0]': "presentation() === 'sheet'",
    '[attr.data-presentation]': 'presentation()',
    '[attr.id]': 'panelId()',
    'data-testid': 'expression-picker',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class ExpressionPickerComponent {
  private readonly remembered = inject(ComposerExpressionTabPreference);
  private readonly recentEmoji = inject(RecentEmojiService);
  private readonly skinTone = inject(EmojiSkinTonePreference);
  private readonly destroyRef = inject(DestroyRef);
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');
  private readonly gifPicker = viewChild(GifPickerComponent);
  private readonly stickerPicker = viewChild(StickerPickerComponent);
  /**
   * The anchored layer holding the panel, when it is one. It keeps the panel between opens,
   * so a reopen does not create it again; a sheet has no such layer.
   */
  private readonly layer = inject(TrnAnchoredOverlayDirective, {
    optional: true,
  });
  /**
   * The tab chosen since the panel was last shown; null until one is. Cleared on each show,
   * so a kept panel opens on the remembered tab even if the phone's sheet chose another.
   */
  private readonly chosen = signal<ComposerExpressionTab | null>(null);

  private readonly translate = roomsTranslator('composer');
  /** Read here, not through `*transloco`: the panel puts focus on its content as it opens. */
  protected readonly copy = computed(() => {
    const t = this.translate();
    return {
      tabs: t('composer.expression.tabs'),
      gif: t('composer.expression.gif'),
      sticker: t('composer.expression.sticker'),
      emoji: t('composer.expression.emoji'),
      yourEmoji: t('composer.expression.yourEmoji'),
    } satisfies Record<ComposerExpressionTab | 'tabs' | 'yourEmoji', string>;
  });
  private readonly canAddEmoji = inject(AddToMyEmojiService).available;
  protected readonly recent = this.recentEmoji.recent;
  protected readonly tone = this.skinTone.tone;
  /** How many times the panel has been shown; see {@link TrnAnchoredOverlayDirective.shown}. */
  protected readonly shown = computed(() => this.layer?.shown() ?? 0);

  /** Element id, so the composer's trigger can point `aria-controls` at the panel. */
  readonly panelId = input.required<string>();
  /** Whether a GIF provider and API key are configured. */
  readonly gifEnabled = input(false);
  /** Whether the room has at least one sticker-capable pack entry. */
  readonly stickerEnabled = input(false);
  readonly stickerPacks = input<readonly ImagePack[]>([]);
  /** A chosen GIF is being fetched. */
  readonly gifBusy = input(false);
  /** Anchored above the composer, or filling a bottom sheet on a phone or narrow screen. */
  readonly presentation = input<'popover' | 'sheet'>('popover');

  /** What to insert: the emoji, or the `:shortcode:` of a custom one. */
  readonly emojiPick = output<string>();
  readonly gifSelect = output<GifResult>();
  readonly stickerSelect = output<ImagePackImage>();
  readonly manage = output<void>();
  /** Escape inside the anchored panel, or the sticker picker's own dismiss. */
  readonly dismiss = output<void>();

  /** The personal pack's emoji, from the room's packs (the personal pack is listed first). */
  protected readonly yourEmoji = computed<TrnPickerImageGroup<ImagePackImage>>(
    () => ({
      id: PERSONAL_IMAGE_PACK_ID,
      title: this.copy().yourEmoji,
      images:
        this.stickerPacks()
          .find((pack) => pack.id === PERSONAL_IMAGE_PACK_ID)
          // Another client's code (`blob.cat`) never matches on send, so it would go out as text.
          ?.images.filter(
            (image) =>
              image.usage.includes('emoticon') &&
              SHORTCODE_PATTERN.test(image.shortcode),
          ) ?? [],
      canAdd: this.canAddEmoji(),
    }),
  );

  protected readonly tabs = computed<readonly ComposerExpressionTab[]>(() =>
    COMPOSER_EXPRESSION_TABS.filter((tab) => {
      switch (tab) {
        case 'gif':
          return this.gifEnabled();
        case 'sticker':
          return this.stickerEnabled() && this.stickerPacks().length > 0;
        case 'emoji':
          return true;
      }
    }),
  );

  /** The chosen tab, else the one this device used last, else Emoji when that is gone. */
  protected readonly active = computed<ComposerExpressionTab>(() => {
    const wanted = this.chosen() ?? this.remembered.tab();
    return this.tabs().includes(wanted) ? wanted : 'emoji';
  });

  /**
   * One side inset for the tab row and every tab's content, so the selected tab and the
   * search line up: the sheet's 12px, and 8px inside the desktop card. The emoji picker
   * insets itself by the same.
   */
  protected readonly inset = computed(() =>
    this.presentation() === 'sheet'
      ? 'var(--trinity-space-4)'
      : 'var(--trinity-space-3)',
  );

  constructor() {
    this.recentEmoji.run().pipe(takeUntilDestroyed()).subscribe();

    // Shown again without being created again: redo what creation did (the GIF and sticker
    // pickers focus their search; the emoji picker does it itself from `shown`).
    const injector = inject(Injector);
    let firstShown = true;
    effect(() => {
      this.shown();
      untracked(() => {
        if (firstShown) {
          firstShown = false;
          return;
        }
        this.chosen.set(null);
        afterNextRender(
          () => {
            this.gifPicker()?.focusSearch();
            this.stickerPicker()?.focusSearch();
          },
          { injector },
        );
      });
    });

    // A sheet opens with focus on its content, unless focus is already inside. Not the
    // dialog's own autofocus: it runs later and would pull focus out of a search field a
    // picker has already focused (Emoji focuses its own only with a mouse).
    afterNextRender(() => {
      const content = this.content().nativeElement;
      if (
        this.presentation() === 'sheet' &&
        !content.contains(content.ownerDocument.activeElement)
      ) {
        content.focus();
      }
    });
  }

  /** A tab chosen in the row; the value is always one of {@link tabs}. */
  protected onTabChange(value: string | undefined): void {
    const tab = this.tabs().find((candidate) => candidate === value);
    if (!tab) {
      return;
    }
    this.chosen.set(tab);
    this.remembered
      .remember(tab)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** A custom emoji goes in as `:shortcode:`, which the send path turns into the image. */
  protected onPicked(pick: TrnPick<ImagePackImage, unknown>): void {
    if (pick.kind === 'emoji') {
      this.recentEmoji.record(pick.native);
      this.emojiPick.emit(pick.native);
    } else if (pick.kind === 'image') {
      this.recentEmoji.record(pick.image.url);
      this.emojiPick.emit(`:${pick.image.shortcode}:`);
    }
  }

  protected rememberTone(tone: TrnSkinTone): void {
    this.skinTone
      .remember(tone)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Every Escape inside ends here, the emoji picker's too, so its `dismiss` is not bound. */
  protected onEscape(event: Event): void {
    // A sheet is a dialog, which closes itself on Escape and restores focus to the trigger.
    if (this.presentation() === 'sheet') {
      return;
    }
    event.preventDefault();
    this.dismiss.emit();
  }
}
