import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  type TemplateRef,
  afterRenderEffect,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { commonTranslator } from '@trinity/runtime/i18n';
import { rootFontSize } from '@trinity/util/ui';
import { type GridSection, layoutRows } from '../grid/grid-layout';
import { PickerGridComponent } from '../grid/picker-grid.component';
import type {
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
} from '../trn-picker.model';
import type { PickerTabContent } from './picker-tab-content';
import { restedText } from './rested-text';

const COLUMNS = 4;
/** In px at the default text size, which they grow with. */
const HEADING = 32;
const MIN_GAP = 6;

/** Descriptions come from other people's packs, of any length. */
const LABEL_LIMIT = 256;

@Component({
  selector: 'trn-sticker-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, PickerGridComponent],
  templateUrl: './sticker-tab.component.html',
  host: { class: 'flex flex-col' },
})
export class StickerTabComponent<
  I extends TrnPickerImage,
> implements PickerTabContent {
  private readonly grid = viewChild.required(PickerGridComponent<I>);
  private readonly creditLines =
    viewChildren<ElementRef<HTMLElement>>('credit');
  private readonly gridSize = signal({ width: 0, textScale: 1 });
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

  private readonly searched = computed(() =>
    this.query().trim().toLocaleLowerCase(),
  );

  private readonly foundGroups = computed(() =>
    this.groups().map((group) => ({
      ...group,
      images: group.images.filter((image) => matches(image, this.searched())),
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
      trailing: canAdd && !!this.addTemplate(),
      credit: credit
        ? { text: credit, height: this.creditHeights().get(credit) ?? 0 }
        : undefined,
    })),
  );

  protected readonly gridLayout = computed(() => {
    const { width, textScale } = this.gridSize();
    const gaps = COLUMNS - 1;
    // Cells of whole pixels: a browser rounds them up, and the grid would clip the last card.
    const cell = Math.floor((width - gaps * MIN_GAP * textScale) / COLUMNS);
    return layoutRows(this.sections(), {
      width,
      minCell: cell,
      columns: COLUMNS,
      heading: HEADING * textScale,
      gap: (width - COLUMNS * cell) / gaps,
    });
  });

  /** What Enter picks, marked until another sticker is highlighted. */
  protected readonly enterTarget = computed(() =>
    this.searched() && !this.active() ? (this.found()[0] ?? null) : null,
  );

  private readonly resultText = computed(() => {
    const count = this.found().length;
    if (!this.searched()) {
      return '';
    }
    return count
      ? this.t('components.picker.results', { count })
      : this.t('components.picker.noStickers');
  });
  protected readonly announcement = restedText(this.resultText);

  constructor() {
    effect(() => {
      this.query();
      untracked(() => this.reset());
    });
    afterRenderEffect(() => this.measureCredits());
  }

  reset(): void {
    this.grid().reset();
  }

  pickFirstResult(): void {
    const first = this.found().at(0);
    if (this.searched() && first) {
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
    this.gridSize.set({ width, textScale: rootFontSize() / 16 });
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

function matches({ shortcode, body }: TrnPickerImage, query: string): boolean {
  return [shortcode, body].some((text) =>
    text.toLocaleLowerCase().includes(query),
  );
}
