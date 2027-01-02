import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  type TemplateRef,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { scrollBehavior } from '@trinity/util/ui';
import { CellMenuGesture } from './cell-menu-gesture';
import {
  type GridCell,
  type GridLayout,
  extentOf,
  canPin,
  findAgain,
  moveCell,
  pinnedHeading,
  sectionsOf,
  visiblePart,
} from './grid-layout';
import { GridTabStop } from './grid-tab-stop';

/** How far beyond the visible area cells are drawn. */
const OVERSCAN_PX = 200;
const NEAR_END_PX = 400;

let nextId = 0;

/**
 * Draws the cells of a layout near the visible area, with one Tab stop for all of them.
 * It scrolls itself, so its host gives it a height. Keys are unique within a section.
 */
@Component({
  selector: 'trn-picker-grid',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  templateUrl: './picker-grid.component.html',
  styleUrl: './picker-grid.component.scss',
  host: {
    // Firefox makes every scroll container a Tab stop of its own.
    tabindex: '-1',
    '(scroll)': 'readScrollTop()',
    '(keydown)': 'onKeydown($event)',
    '(focusin)': 'onFocusIn($event)',
    '(focusout)': 'highlighted.set(null)',
    '(pointerdown)':
      'menuGesture.onPointerDown($event, buttonAt($event.target))',
    '(pointerout)': 'onPointerOut($event)',
    '(pointerup)': 'menuGesture.cancelPress()',
    '(pointercancel)': 'menuGesture.cancelPress()',
    '(contextmenu)':
      'menuGesture.onContextMenu($event, buttonAt($event.target))',
  },
})
export class PickerGridComponent<T> {
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly content =
    viewChild.required<ElementRef<HTMLElement>>('content');

  private readonly scrollTop = signal(0);
  private readonly viewportHeight = signal(0);
  private contentWidth = 0;

  private endReportedFor: GridLayout<T> | null = null;

  readonly layout = input.required<GridLayout<T>>();
  readonly keyOf = input.required<(item: T) => string>();
  readonly labelOf = input.required<(item: T) => string>();
  /** Whether `menu` is asked for on an item. On the others a long press picks, as a tap does. */
  readonly hasMenu = input.required<(item: T) => boolean>();
  readonly cell = input.required<TemplateRef<{ $implicit: T }>>();
  /** Fills the trailing cells. Its control takes part in the Tab order only while `tabbable`. */
  readonly trailing = input<TemplateRef<{ tabbable: boolean }> | null>(null);

  /**
   * A control of its own next to a cell's button, such as a star. It places itself in the cell
   * and stays out of the Tab order, so the menu should offer the same action.
   */
  readonly beside = input<TemplateRef<{ $implicit: T }> | null>(null);

  /** The item to outline where there is a mouse. */
  readonly marked = input<T | null>(null);

  readonly pick = output<T>();
  /** The item under the pointer or with focus. */
  readonly active = output<T | null>();
  /** With the button it was asked for on. */
  readonly menu = output<{ item: T; button: HTMLElement }>();
  /** At most once per layout object. */
  readonly nearEnd = output<void>();
  /** The section at the top of the visible area. */
  readonly section = output<string>();
  /** The width there is for cells, which the layout is computed from. */
  readonly width = output<number>();

  protected readonly tabStop = new GridTabStop<T>(this.layout, this.keyOf);

  protected readonly highlighted = linkedSignal<
    GridLayout<T>,
    GridCell<T> | null
  >({
    source: () => this.layout(),
    computation: (layout, previous) =>
      previous?.value ? findAgain(layout, previous.value, this.keyOf()) : null,
  });
  private readonly activeItem = computed(
    () => this.highlighted()?.item ?? null,
  );

  private readonly sections = computed(() => sectionsOf(this.layout()));

  /** The browser limits a scroll position to a shorter layout only after that is drawn. */
  private readonly top = computed(() => {
    const furthest = this.layout().height - this.viewportHeight();
    return Math.min(this.scrollTop(), Math.max(0, furthest));
  });

  protected readonly drawnSections = computed(() => {
    const { cells, headings } = visiblePart(
      this.layout(),
      this.top() - OVERSCAN_PX,
      this.top() + this.viewportHeight() + OVERSCAN_PX,
      this.tabStop.index(),
    );
    const titled = new Set(headings.map(({ section }) => section));
    return this.sections()
      .map((section) => ({
        ...section,
        cells: cells.filter((cell) => cell.section === section.id),
      }))
      .filter(({ id, cells }) => cells.length > 0 || titled.has(id));
  });

  private readonly topSection = computed(() => {
    const sections = this.sections();
    // One pixel of tolerance: browsers round scroll positions.
    const reached = sections.filter(({ top }) => top <= this.top() + 1);
    return reached.at(-1) ?? sections[0];
  });

  protected readonly pinned = computed(() =>
    pinnedHeading(this.sections(), this.top(), this.viewportHeight()),
  );

  private readonly isNearEnd = computed(() => {
    const { cells, height } = this.layout();
    const bottom = this.top() + this.viewportHeight();
    return cells.length > 0 && bottom >= height - NEAR_END_PX;
  });

  protected readonly menuGesture = new CellMenuGesture((button) =>
    this.openMenu(button),
  );
  protected readonly id = `trn-picker-grid-${nextId++}`;

  constructor() {
    afterNextRender(() => this.watchSize());
    // Not in `host`, where every move would draw the cells again.
    this.host.addEventListener('pointermove', (e) => this.onPointerMove(e));

    effect(() => {
      const item = this.activeItem();
      untracked(() => this.active.emit(item));
    });
    effect(() => {
      const section = this.topSection()?.id;
      if (section !== undefined) {
        untracked(() => this.section.emit(section));
      }
    });
    effect(() => {
      const layout = this.layout();
      if (this.isNearEnd() && this.endReportedFor !== layout) {
        this.endReportedFor = layout;
        untracked(() => this.nearEnd.emit());
      }
    });
    effect(() => {
      this.drawnSections();
      untracked(() => this.tabStop.keepFocus());
    });
  }

  /** Focuses the first cell, which may lie below other content, from wherever the grid was. */
  focusFirst(): void {
    this.reset();
    const first = this.layout().cells.at(0);
    if (first) {
      this.moveTo(first);
    } else {
      this.tabStop.focus(); // The cells may only come with the next render.
    }
  }

  /** Also moves the Tab stop there, or Tab would scroll back to where it was. */
  scrollToSection(id: string): void {
    const section = this.sections().find((s) => s.id === id);
    if (section) {
      this.tabStop.moveTo(section.firstCell);
      this.host.scrollTo({ top: section.top, behavior: scrollBehavior() });
    }
  }

  /** Back to the top, with the first cell as the Tab stop. */
  reset(): void {
    this.tabStop.moveTo(null);
    this.setScrollTop(0);
  }

  protected keyOfCell(cell: GridCell<T>): string | null {
    return cell.item === null ? null : this.keyOf()(cell.item);
  }

  protected onClick(item: T): void {
    if (!this.menuGesture.endsPress()) {
      this.pick.emit(item);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const cell = this.cellAt(event.target);
    const button = this.buttonAt(event.target);
    if (!cell || this.menuGesture.onKeydown(event, button)) {
      return;
    }
    if (event.altKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (event.ctrlKey) {
      this.onControlKeydown(event);
      return;
    }
    // From the Tab stop, which a held key moves faster than focus can follow.
    const target = moveCell(
      this.layout(),
      this.tabStop.index(),
      event.key,
      this.pageHeight(),
    );
    if (target !== null) {
      event.preventDefault();
      this.moveTo(this.layout().cells[target]);
    }
  }

  protected onFocusIn(event: FocusEvent): void {
    const cell = this.cellAt(event.target);
    if (cell) {
      this.tabStop.cell.set(cell);
      this.highlighted.set(cell);
    }
  }

  /** Going to the control beside the button does not leave the cell. */
  protected onPointerOut(event: PointerEvent): void {
    const cell = this.cellAt(event.relatedTarget);
    if (!cell || cell !== this.highlighted()) {
      this.highlighted.set(this.cellAt(document.activeElement));
    }
  }

  /** Null on a control beside a cell's button, which has no part in the cell's menu. */
  protected buttonAt(target: EventTarget | null): HTMLElement | null {
    return target instanceof Element
      ? target.closest<HTMLElement>('.picker-grid__button')
      : null;
  }

  protected readScrollTop(): void {
    this.scrollTop.set(this.host.scrollTop);
  }

  /** The browser would only scroll, away from the focused cell. */
  private onControlKeydown(event: KeyboardEvent): void {
    const last = this.layout().cells.at(-1);
    if (event.key === 'Home') {
      event.preventDefault();
      this.focusFirst();
    } else if (event.key === 'End' && last) {
      event.preventDefault();
      this.moveTo(last);
    }
  }

  /** Not `pointerover`: that also fires when the arrow keys scroll cells under a resting mouse. */
  private onPointerMove(event: PointerEvent): void {
    this.highlighted.set(this.cellAt(event.target));
    this.menuGesture.onPointerMove(event);
  }

  /** False without a menu, or when a new layout dropped the cell during a long press. */
  private openMenu(button: HTMLElement): boolean {
    const item = this.cellAt(button)?.item ?? null;
    if (item === null || !this.hasMenu()(item)) {
      return false;
    }
    this.menu.emit({ item, button });
    return true;
  }

  /** Without what the pinned heading covers, so that no row is passed unseen. */
  private pageHeight(): number {
    const height = this.viewportHeight();
    const heading = this.topSection()?.heading;
    return heading && canPin(heading, height)
      ? height - heading.height
      : height;
  }

  private cellAt(target: EventTarget | null): GridCell<T> | null {
    if (!(target instanceof Element) || !this.host.contains(target)) {
      return null;
    }
    const box = target.closest<HTMLElement>('[data-cell-index]');
    return this.layout().cells[Number(box?.dataset['cellIndex'])] ?? null;
  }

  private moveTo(cell: GridCell<T>): void {
    this.tabStop.cell.set(cell);
    const { scrollTop, clientHeight } = this.host;
    const { top, bottom } = extentOf(this.layout(), cell, clientHeight);
    if (top < scrollTop) {
      this.setScrollTop(top);
    } else if (bottom > scrollTop + clientHeight) {
      this.setScrollTop(Math.min(top, bottom - clientHeight));
    }
    this.tabStop.focus();
  }

  private setScrollTop(top: number): void {
    this.host.scrollTop = top;
    this.readScrollTop();
  }

  private watchSize(): void {
    this.measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => this.measure());
    observer.observe(this.host);
    this.injector.get(DestroyRef).onDestroy(() => observer.disconnect());
  }

  private measure(): void {
    // Not `getBoundingClientRect`, which a popover's opening animation scales.
    const width = this.content().nativeElement.clientWidth;
    if (width === 0) {
      return; // Hidden: keep the cells for when it is shown again.
    }
    this.viewportHeight.set(this.host.clientHeight);
    this.readScrollTop();
    if (width !== this.contentWidth) {
      this.contentWidth = width;
      this.width.emit(width);
    }
  }
}
