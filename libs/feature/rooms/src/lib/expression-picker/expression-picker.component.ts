import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope } from '@jsverse/transloco';
import {
  TrnPickerAddTemplate,
  TrnButton,
  TrnPickerComponent,
  TrnPickerGifTemplate,
  TrnPickerImageTemplate,
  TrnPickerStickerActionsTemplate,
  type TrnPick,
  type TrnSkinTone,
} from '@trinity/components/controls';
import {
  TrnAnchoredOverlayDirective,
  TrnOverlaySurfaceDirective,
} from '@trinity/components/overlay';
import { type GifResult } from '@trinity/data-access/gif';
import {
  RecentEmojiService,
  type ImagePack,
  type ImagePackImage,
} from '@trinity/data-access/media';
import {
  ComposerExpressionTabPreference,
  EmojiSkinTonePreference,
  type ComposerExpressionTab,
} from '@trinity/data-access/timeline';
import { commonTranslator } from '@trinity/runtime/i18n';
import { GifThumbComponent } from '../gif-picker/gif-thumb.component';
import { AddImagesTileComponent } from '../shared/add-images-tile/add-images-tile.component';
import { AddToMyEmojiService } from '../shared/add-to-my-emoji.service';
import { roomsTranslator } from '../shared/rooms-translator';
import { StickerImageComponent } from '../sticker-image/sticker-image.component';
import { GifPickerSource } from './gif-picker-source';
import { ownEmojiGroup, stickerGroups } from './image-groups';

/**
 * The composer's one panel for emoji, stickers and GIFs: the picker, with what the account,
 * the room and the device have to offer.
 *
 * One surface: as a popover it draws one overlay card; in a bottom sheet the sheet is the
 * only surface.
 *
 * The composer owns whether it is open and what each pick does; the panel owns which tab
 * shows, remembered per device through {@link ComposerExpressionTabPreference}.
 */
@Component({
  selector: 'trn-expression-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer'), GifPickerSource],
  imports: [
    AddImagesTileComponent,
    GifThumbComponent,
    NgTemplateOutlet,
    StickerImageComponent,
    TrnButton,
    TrnOverlaySurfaceDirective,
    TrnPickerAddTemplate,
    TrnPickerComponent,
    TrnPickerGifTemplate,
    TrnPickerImageTemplate,
    TrnPickerStickerActionsTemplate,
  ],
  templateUrl: './expression-picker.component.html',
  host: {
    class: 'flex flex-col items-stretch',
    // Popover: the picker's width, clamped to the viewport less the overlay's 8px margins.
    '[style.width]': "presentation() === 'sheet' ? '100%' : '22rem'",
    '[style.max-width]':
      "presentation() === 'sheet' ? null : 'calc(100vw - 1rem)'",
    // A sheet: a flex column from the body down to the picker's grid, so the grid shrinks to
    // fit a sheet capped below its content (a phone held sideways) instead of the sheet
    // scrolling around it.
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
  /**
   * The anchored layer holding the panel, when it is one. It keeps the panel between opens,
   * so a reopen does not create it again; a sheet has no such layer.
   */
  private readonly layer = inject(TrnAnchoredOverlayDirective, {
    optional: true,
  });
  private readonly common = commonTranslator();
  private readonly canAddImages = inject(AddToMyEmojiService).available;
  private readonly gifSource = inject(GifPickerSource);

  protected readonly t = roomsTranslator('composer');
  protected readonly recent = this.recentEmoji.recent;
  protected readonly tone = this.skinTone.tone;
  /** How many times the panel has been shown; see {@link TrnAnchoredOverlayDirective.shown}. */
  protected readonly shown = computed(() => this.layer?.shown() ?? 0);
  /**
   * The tab chosen since the panel was last shown; null until one is. Cleared on each show,
   * so a kept panel opens on the remembered tab even if the phone's sheet chose another.
   */
  private readonly chosen = linkedSignal<number, ComposerExpressionTab | null>({
    source: this.shown,
    computation: () => null,
  });
  protected readonly tab = computed(
    () => this.chosen() ?? this.remembered.tab(),
  );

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
  /** Escape inside the anchored panel. */
  readonly dismiss = output<void>();

  protected readonly yourEmoji = computed(() =>
    ownEmojiGroup(
      this.stickerPacks(),
      this.t()('composer.expression.yourEmoji'),
      this.canAddImages(),
    ),
  );

  protected readonly stickers = computed(() => {
    const packs = this.stickerPacks();
    if (!this.stickerEnabled() || packs.length === 0) {
      return null;
    }
    const t = this.t();
    const texts = {
      yours: t('composer.sticker.yours'),
      allRooms: t('composer.sticker.allRooms'),
      thisRoom: t('composer.sticker.thisRoom'),
      unnamed: this.common('imagePack.unnamed'),
    };
    return stickerGroups(packs, texts, this.canAddImages());
  });

  protected readonly gifs = computed(() =>
    this.gifEnabled() ? this.gifSource : null,
  );

  constructor() {
    this.recentEmoji.run().pipe(takeUntilDestroyed()).subscribe();

    // A sheet opens with focus on its content, unless the picker has put it in its
    // search field. Not the dialog's own autofocus: it runs later and would take it back out.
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

  protected rememberTab(tab: ComposerExpressionTab): void {
    this.chosen.set(tab);
    this.remembered
      .remember(tab)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** A custom emoji goes in as `:shortcode:`, which the send path turns into the image. */
  protected onPicked(pick: TrnPick<ImagePackImage, GifResult>): void {
    if (pick.kind === 'gif') {
      this.gifSelect.emit(pick.gif);
    } else if (pick.kind === 'emoji') {
      this.recentEmoji.record(pick.native);
      this.emojiPick.emit(pick.native);
    } else if (pick.from === 'sticker') {
      this.stickerSelect.emit(pick.image);
    } else {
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

  /** Every Escape inside ends here, the picker's too, so its `dismiss` is not bound. */
  protected onEscape(event: Event): void {
    // A sheet is a dialog, which closes itself on Escape and restores focus to the trigger.
    if (this.presentation() === 'sheet') {
      return;
    }
    event.preventDefault();
    this.dismiss.emit();
  }
}
