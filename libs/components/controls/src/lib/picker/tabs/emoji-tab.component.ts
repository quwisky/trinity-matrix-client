import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type TemplateRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { commonTranslator } from '@trinity/runtime/i18n';
import { mediaQuerySignal, rootFontSize } from '@trinity/util/ui';
import { debounceTime } from 'rxjs';
import { TrnEmojiIndex } from '../emoji/trn-emoji-index.service';
import { type GridSection, layoutRows } from '../grid/grid-layout';
import { PickerGridComponent } from '../grid/picker-grid.component';
import { SkinToneMenuComponent } from '../skin-tone-menu.component';
import {
  type TrnEmojiEntry,
  type TrnEmojiGroup,
  type TrnPick,
  type TrnPickerImage,
  type TrnPickerImageGroup,
  type TrnSkinTone,
  withSkinTone,
} from '../trn-picker.model';
import {
  type EmojiItem,
  emojiItem,
  imageItem,
  recentItems,
} from './emoji-item';

/** In px at the default text size, which they grow with. */
const CELL = 36;
const TOUCH_CELL = 44;
const HEADING = 32;

const ANNOUNCE_DELAY_MS = 500;

/** Shown as recent until something has been picked. */
const USUAL_EMOJI = [
  ...['👍', '😀', '😘', '😍', '😆', '😜', '😅', '😂'],
  ...['😱', '😞', '😒', '😩', '😭', '😎', '❤️', '💩'],
];

const GROUPS: readonly { id: TrnEmojiGroup; icon: string }[] = [
  { id: 'people', icon: '😀' },
  { id: 'nature', icon: '🐻' },
  { id: 'foods', icon: '🍔' },
  { id: 'activity', icon: '⚽' },
  { id: 'places', icon: '✈️' },
  { id: 'objects', icon: '💡' },
  { id: 'symbols', icon: '❤️' },
  { id: 'flags', icon: '🏁' },
];

@Component({
  selector: 'trn-emoji-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, PickerGridComponent, SkinToneMenuComponent],
  templateUrl: './emoji-tab.component.html',
  host: { class: 'flex flex-col' },
})
export class EmojiTabComponent<I extends TrnPickerImage> {
  private readonly index = inject(TrnEmojiIndex);
  private readonly hasCoarsePointer = mediaQuerySignal(
    '(pointer: coarse)',
    inject(DestroyRef),
  );
  private readonly grid = viewChild(PickerGridComponent<EmojiItem<I>>);

  private readonly gridSize = signal({ width: 0, textScale: 1 });
  private readonly active = signal<EmojiItem<I> | null>(null);

  protected readonly t = commonTranslator();
  protected readonly isLoaded = this.index.loaded;
  protected readonly topSection = signal('');
  protected readonly toneMenu = signal<{
    readonly item: EmojiItem<I>;
    readonly button: HTMLElement;
  } | null>(null);

  readonly query = input.required<string>();
  readonly layout = input.required<'panel' | 'sheet'>();
  readonly recent = input.required<readonly string[]>();
  readonly customEmoji = input.required<TrnPickerImageGroup<I> | null>();
  readonly skinTone = input.required<TrnSkinTone>();
  readonly imageTemplate = input<TemplateRef<{ $implicit: unknown }>>();
  readonly addTemplate = input<TemplateRef<{ tabbable: boolean }>>();

  readonly picked = output<TrnPick<I, never>>();

  protected readonly isSearching = computed(() => this.query().trim() !== '');

  private readonly customSection = computed<GridSection<EmojiItem<I>> | null>(
    () => {
      const group = this.customEmoji();
      const canAdd = !!group?.canAdd && !!this.addTemplate();
      if (!group || (group.images.length === 0 && !canAdd)) {
        return null;
      }
      const items = group.images.map((image) => imageItem(image));
      const { title, note } = group;
      return { id: 'custom', title, note, items, trailing: canAdd };
    },
  );

  protected readonly categories = computed(() => [
    { id: 'recent', icon: '🕘', label: this.nameOf('recent') },
    ...(this.customSection()
      ? [
          {
            id: 'custom',
            icon: '⭐',
            label: this.t('components.picker.yourEmoji'),
          },
        ]
      : []),
    ...GROUPS.map(({ id, icon }) => ({ id, icon, label: this.nameOf(id) })),
  ]);

  /** Empty while the data is loading, so that Enter has nothing to pick. */
  protected readonly results = computed<readonly EmojiItem<I>[]>(() => {
    if (!this.isSearching() || !this.isLoaded()) {
      return [];
    }
    const images = (this.customEmoji()?.images ?? []).map((image) => {
      const code = image.shortcode.toLowerCase();
      // Shortcodes run words together (`blobparty`), so a word may start anywhere in one.
      const words = [...code].map((_, start) => code.slice(start));
      return { item: imageItem(image), shortcodes: [code], words };
    });
    return this.index
      .search(this.query(), undefined, images)
      .map((found) => ('item' in found ? found.item : this.itemOf(found)));
  });

  private readonly groupSections = computed(() => {
    const entries = this.index.entries();
    return GROUPS.map(({ id }) => ({
      id,
      title: this.nameOf(id),
      items: entries
        .filter(({ group }) => group === id)
        .map((entry) => this.itemOf(entry)),
    }));
  });

  private readonly recentSection = computed(() => {
    const find = (native: string) => this.index.find(native);
    const images = this.customEmoji()?.images ?? [];
    const recent = recentItems(this.recent(), images, find);
    const usual = () =>
      USUAL_EMOJI.flatMap((native) => find(native) ?? []).map((entry) =>
        this.itemOf(entry),
      );
    return {
      id: 'recent',
      title: this.nameOf('recent'),
      items: recent.length ? recent : usual(),
    };
  });

  private readonly sections = computed<readonly GridSection<EmojiItem<I>>[]>(
    () => {
      if (this.isSearching()) {
        const title = this.nameOf('search');
        return [{ id: 'results', title, items: this.results() }];
      }
      const custom = this.customSection();
      return [
        this.recentSection(),
        ...(custom ? [custom] : []),
        ...this.groupSections(),
      ];
    },
  );

  protected readonly gridLayout = computed(() => {
    const { width, textScale } = this.gridSize();
    const isForTouch = this.layout() === 'sheet' || this.hasCoarsePointer();
    return layoutRows(this.sections(), {
      width,
      minCell: (isForTouch ? TOUCH_CELL : CELL) * textScale,
      heading: HEADING * textScale,
      gap: 0,
    });
  });

  /** What Enter picks, marked until another emoji is highlighted. */
  protected readonly enterTarget = computed(() =>
    this.active() ? null : (this.results()[0] ?? null),
  );
  protected readonly named = computed(
    () => this.toneMenu()?.item ?? this.active() ?? this.enterTarget(),
  );

  private readonly resultText = computed(() => {
    const count = this.results().length;
    if (!this.isSearching() || !this.isLoaded()) {
      return '';
    }
    return count
      ? this.t('components.picker.results', { count })
      : this.t('components.emoji.notFound');
  });
  protected readonly announcement = toSignal(
    toObservable(this.resultText).pipe(debounceTime(ANNOUNCE_DELAY_MS)),
    { initialValue: '' },
  );

  constructor() {
    effect(() => {
      this.query();
      untracked(() => this.reset());
    });
  }

  /** Back to the top, with no menu open. */
  reset(): void {
    this.toneMenu.set(null);
    this.grid()?.reset();
  }

  pickFirstResult(): void {
    const first = this.results().at(0);
    if (first) {
      this.picked.emit(first.pick);
    }
  }

  focusGrid(): void {
    this.grid()?.focusFirst();
  }

  protected readonly keyOf = (item: EmojiItem<I>): string => item.key;
  protected readonly labelOf = (item: EmojiItem<I>): string => item.label;

  protected onWidth(width: number): void {
    this.gridSize.set({ width, textScale: rootFontSize() / 16 });
  }

  protected onActive(item: EmojiItem<I> | null): void {
    this.active.set(item);
  }

  protected jumpTo(section: string): void {
    this.grid()?.scrollToSection(section);
  }

  protected openToneMenu(at: {
    item: EmojiItem<I>;
    button: HTMLElement;
  }): void {
    if (at.item.tones.length) {
      this.toneMenu.set(at);
    }
  }

  protected closeToneMenu(tone: TrnSkinTone | null): void {
    const item = this.toneMenu()?.item;
    this.toneMenu.set(null);
    if (item?.pick.kind === 'emoji' && tone !== null) {
      this.picked.emit({ ...item.pick, native: item.tones[tone] });
    }
  }

  private nameOf(section: TrnEmojiGroup | 'recent' | 'search'): string {
    return this.t(`components.emoji.categories.${section}`);
  }

  private itemOf(entry: TrnEmojiEntry): EmojiItem<I> {
    return emojiItem(entry, withSkinTone(entry, this.skinTone()));
  }
}
