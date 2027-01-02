import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  type TemplateRef,
  afterRenderEffect,
  computed,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { commonTranslator } from '@trinity/runtime/i18n';
import { foldText } from '../emoji/emoji-words';
import { type GridSection, layoutRows } from '../grid/grid-layout';
import { PickerGridComponent } from '../grid/picker-grid.component';
import type {
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
} from '../trn-picker.model';
import { gridSizeFor } from './grid-size';
import type { PickerTabContent } from './picker-tab-content';
import { SearchOutcomeComponent } from './search-outcome.component';

const COLUMNS = 4;
/** In px at the default text size, which they grow with. */
const MIN_GAP = 6;

/** Descriptions come from other people's packs, of any length. */
const LABEL_LIMIT = 256;

@Component({
  selector: 'trn-sticker-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, PickerGridComponent, SearchOutcomeComponent],
  templateUrl: './sticker-tab.component.html',
  host: { class: 'flex flex-col' },
})
export class StickerTabComponent<
  I extends TrnPickerImage,
> implements PickerTabContent {
  private readonly grid = viewChild.required(PickerGridComponent<I>);
  private readonly creditLines =
    viewChildren<ElementRef<HTMLElement>>('credit');
  private readonly gridSize = signal(gridSizeFor(0));
  private readonly creditHeights = signal<ReadonlyMap<string, number>>(
    new Map(),
  );

  protected readonly t = commonTranslator();
  protected readonly active = signal<I | null>(null);

  readonly query = input.required<string>();
  readonly layout = input.required<'panel' | 'sheet'>();
  readonly groups = input.required<readonly TrnPickerImageGroup<I>[]>();
  readonly imageTemplate = input<TemplateRef<{ $implicit: unknown }>>();
  readonly addTemplate = input<TemplateRef<{ tabbable: boolean }>>();

  readonly picked = output<TrnPick<I, never>>();

  private readonly typedWords = computed(() =>
    foldText(this.query()).split(/\s+/).filter(Boolean),
  );
  private readonly isSearching = computed(() => this.typedWords().length > 0);

  private readonly foundGroups = computed(() =>
    this.groups().map((group) => ({
      ...group,
      images: group.images.filter((image) => matches(image, this.typedWords())),
    })),
  );
  protected readonly found = computed(() =>
    this.foundGroups().flatMap(({ images }) => images),
  );

  protected readonly credits = computed(
    () => new Set(this.groups().flatMap(({ credit }) => credit || [])),
  );

  private readonly sections = computed<readonly GridSection<I>[]>(() =>
    this.foundGroups().map(({ id, title, note, credit, images, canAdd }) => ({
      id,
      title,
      note,
      items: images,
      trailing: canAdd && !this.isSearching() && !!this.addTemplate(),
      credit: credit
        ? { text: credit, height: this.creditHeights().get(credit) ?? 0 }
        : undefined,
    })),
  );

  protected readonly gridLayout = computed(() => {
    const { width, textScale, heading } = this.gridSize();
    const gaps = COLUMNS - 1;
    // Cells of whole pixels: a browser rounds them up, and the grid would clip the last card.
    const cell = Math.floor((width - gaps * MIN_GAP * textScale) / COLUMNS);
    return layoutRows(this.sections(), {
      width,
      minCell: cell,
      columns: COLUMNS,
      heading,
      gap: (width - COLUMNS * cell) / gaps,
    });
  });

  /** What Enter picks, marked until another sticker is highlighted. */
  protected readonly enterTarget = computed(() =>
    this.isSearching() && !this.active() ? (this.found()[0] ?? null) : null,
  );

  protected readonly resultCount = computed(() =>
    this.isSearching() ? this.found().length : null,
  );

  constructor() {
    afterRenderEffect(() => this.measureCredits());
  }

  reset(): void {
    this.grid().reset();
  }

  pickFirstResult(): void {
    const first = this.found().at(0);
    if (this.isSearching() && first) {
      this.pick(first);
    }
  }

  focusGrid(): void {
    this.grid().focusFirst();
  }

  protected readonly keyOf = (image: I): string => image.shortcode;
  protected readonly labelOf = (image: I): string =>
    image.body.slice(0, LABEL_LIMIT) || image.shortcode;
  protected readonly hasMenu = (): boolean => false;

  protected pick(image: I): void {
    this.picked.emit({ kind: 'image', from: 'sticker', image });
  }

  protected onWidth(width: number): void {
    this.gridSize.set(gridSizeFor(width));
  }

  /** Sets the width here: the one reported in this render would be bound only in the next. */
  private measureCredits(): void {
    const { width } = this.gridSize();
    const heights = this.creditLines().map(({ nativeElement: line }) => {
      line.style.width = `${width}px`;
      return [line.textContent, line.offsetHeight] as const;
    });
    this.creditHeights.set(new Map(heights));
  }
}

/** Every word is somewhere in the shortcode or the description. */
function matches(
  { shortcode, body }: TrnPickerImage,
  words: readonly string[],
): boolean {
  const text = foldText(`${shortcode} ${body}`);
  return words.every((word) => text.includes(word));
}
