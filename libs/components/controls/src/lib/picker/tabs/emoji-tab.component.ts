import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  type TemplateRef,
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
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { commonTranslator } from '@trinity/runtime/i18n';
import { mediaQuerySignal, rootFontSize } from '@trinity/util/ui';
import { debounceTime } from 'rxjs';
import { TrnButton } from '../../button/trn-button';
import { TrnEmojiIndex } from '../emoji/trn-emoji-index.service';
import { type GridSection, layoutRows } from '../grid/grid-layout';
import { PickerGridComponent } from '../grid/picker-grid.component';
import { SkinToneMenuComponent } from '../skin-tone-menu.component';
import type {
  TrnEmojiGroup,
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnRecentEmoji,
  TrnSkinTone,
} from '../trn-picker.model';
import { type EmojiItem, emojiItemsIn } from './emoji-item';
import { customSection, recentItems, searchItems } from './emoji-sections';

/** In px at the default text size, which they grow with. */
const CELL = 36;
const TOUCH_CELL = 44;
const HEADING = 32;

const ANNOUNCE_DELAY_MS = 500;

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
  imports: [
    NgTemplateOutlet,
    PickerGridComponent,
    SkinToneMenuComponent,
    TrnButton,
  ],
  templateUrl: './emoji-tab.component.html',
  host: { class: 'flex flex-col' },
})
export class EmojiTabComponent<I extends TrnPickerImage> {
  private readonly injector = inject(Injector);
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
  protected readonly hasFailed = signal(false);
  protected readonly topSection = signal('');
  protected readonly toneMenu = signal<{
    readonly item: EmojiItem<I>;
    readonly button: HTMLElement;
  } | null>(null);

  readonly query = input.required<string>();
  readonly layout = input.required<'panel' | 'sheet'>();
  readonly recent = input.required<readonly TrnRecentEmoji[]>();
  readonly customEmoji = input.required<TrnPickerImageGroup<I> | null>();
  readonly skinTone = input.required<TrnSkinTone>();
  readonly imageTemplate = input<TemplateRef<{ $implicit: unknown }>>();
  readonly addTemplate = input<TemplateRef<{ tabbable: boolean }>>();

  readonly picked = output<TrnPick<I, never>>();

  protected readonly isSearching = computed(() => this.query().trim() !== '');

  private readonly images = computed(() => this.customEmoji()?.images ?? []);
  private readonly customSection = computed(() =>
    customSection(this.customEmoji(), !!this.addTemplate()),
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
  protected readonly results = computed<readonly EmojiItem<I>[]>(() =>
    this.isSearching() && this.isLoaded()
      ? searchItems(this.query(), this.images(), this.skinTone(), this.index)
      : [],
  );

  private readonly groupSections = computed(() => {
    const entries = this.index.entries();
    return GROUPS.map(({ id }) => ({
      id,
      title: this.nameOf(id),
      items: emojiItemsIn<I>(
        this.skinTone(),
        entries.filter(({ group }) => group === id),
      ),
    }));
  });

  private readonly recentSection = computed(() => ({
    id: 'recent',
    title: this.nameOf('recent'),
    items: recentItems(
      this.recent(),
      this.images(),
      this.skinTone(),
      this.index,
    ),
  }));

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

  load(): Promise<void> {
    this.hasFailed.set(false);
    return this.index.load().catch(() => this.hasFailed.set(true));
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
  protected readonly hasTones = (item: EmojiItem<I>): boolean =>
    item.tones.length > 0;

  /** Focus would otherwise go to the page with the button, where Escape does nothing. */
  protected loadAgain(list: HTMLElement): void {
    list.focus();
    this.hasFailed.set(false);
    // Once the message is gone, so that failing again at once shows and announces a new one.
    afterNextRender(
      () => void this.load().then(() => this.moveFocusToGrid(list)),
      { injector: this.injector },
    );
  }

  /** The list has no name to announce, so it holds focus only until there is a grid. */
  private moveFocusToGrid(list: HTMLElement): void {
    if (document.activeElement === list) {
      afterNextRender(() => this.focusGrid(), { injector: this.injector });
    }
  }

  protected onWidth(width: number): void {
    this.gridSize.set({ width, textScale: rootFontSize() / 16 });
  }

  protected onActive(item: EmojiItem<I> | null): void {
    this.active.set(item);
  }

  protected jumpTo(section: string): void {
    this.grid()?.scrollToSection(section);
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
}
