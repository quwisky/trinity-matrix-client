import {
  DestroyRef,
  type ElementRef,
  Injector,
  type Signal,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import type { PendingInvite } from '@trinity/data-access/room-library';
import {
  buildPrefixSums,
  computeWindow,
  indexAtOffset,
  type WindowResult,
} from '../../message-list/virtual-window';
import type { SidebarItem } from './sidebar-room-list.component';

/** At or below this many lines, render every one (windowing is not worth it). */
const SMALL_LIST_ITEMS = 80;

/** Rendered beyond the viewport on each side, so a fast scroll does not show blanks. */
const OVERSCAN_PX = 400;

/** Whether the browser keeps the content at the fold in place when content above it resizes. */
function hasNativeScrollAnchoring(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('overflow-anchor', 'auto')
  );
}

/** A room row's height before any has been measured: a two-line row at default density. */
const ESTIMATED_ROW_PX = 52;

/**
 * Windowing for the sidebar room list: follows the scroller, measures the rendered lines and
 * computes which lines render and the pads around them. Create it in a field initialiser of
 * the list so its effects and teardown share the list's injection context and lifetime.
 */
export class SidebarListWindow {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  // Windowing state. `scrollTop` and `viewportH` come from the scroller; `regionTop` is where the
  // windowed lines start inside it (below the invites); `measured` keeps each rendered line's real
  // height, bumping `heightVersion` when one changes.
  private readonly scrollTop = signal(0);
  private readonly viewportH = signal(0);
  private readonly regionTop = signal(0);
  private readonly heightVersion = signal(0);
  private readonly measured = new Map<string, number>();
  private readonly observed = new Map<Element, string>();
  private itemObserver?: ResizeObserver;

  private readonly ids = computed(() => this.items().map((item) => item.key));

  /** Measured room rows' typical height, standing in for rows not rendered yet. */
  private readonly estimate = computed(() => {
    this.heightVersion();
    let sum = 0;
    let count = 0;
    for (const [key, height] of this.measured) {
      // Labels and dividers are not room rows. Room ids contain ':' too, so match the prefix.
      if (/^(category|divider):/.test(key)) continue;
      sum += height;
      count++;
    }
    // Whole pixels, so a fraction of a pixel between two rows does not move the list.
    return count ? Math.round(sum / count) : ESTIMATED_ROW_PX;
  });

  private readonly prefix = computed(() => {
    this.heightVersion();
    return buildPrefixSums(this.ids(), {
      measured: this.measured,
      estimate: this.estimate(),
    });
  });

  private readonly windowResult = computed<WindowResult>(() =>
    computeWindow(
      {
        ids: this.ids(),
        heights: { measured: this.measured, estimate: this.estimate() },
        scrollTop: Math.max(0, this.scrollTop() - this.regionTop()),
        viewportHeight: this.viewportH(),
        overscanPx: OVERSCAN_PX,
        pinBottom: false,
        smallListThreshold: SMALL_LIST_ITEMS,
        enabled: this.scroller() !== null && this.viewportH() > 0,
      },
      this.prefix(),
    ),
  );

  /** The lines actually rendered. */
  readonly windowedItems = computed(() => {
    const { startIndex, endIndex } = this.windowResult();
    const all = this.items();
    if (endIndex < 0) return [];
    return startIndex === 0 && endIndex === all.length - 1
      ? all
      : all.slice(startIndex, endIndex + 1);
  });
  readonly topPad = computed(() => this.windowResult().topPadPx);
  readonly bottomPad = computed(() => this.windowResult().bottomPadPx);

  constructor(
    private readonly items: Signal<readonly SidebarItem[]>,
    private readonly scroller: Signal<HTMLElement | null>,
    private readonly invites: Signal<readonly PendingInvite[]>,
    private readonly topSpacer: Signal<ElementRef<HTMLElement> | undefined>,
    private readonly itemHosts: Signal<readonly ElementRef<Element>[]>,
  ) {
    // Follow the scroller. A plain listener rather than a template binding, so a scroll that keeps the
    // same lines rendered costs one signal write and a cheap recompute, not a change-detection pass per event.
    effect((onCleanup) => {
      const el = this.scroller();
      if (!el) return;
      const onScroll = () => this.scrollTop.set(el.scrollTop);
      el.addEventListener('scroll', onScroll, { passive: true });
      this.viewportH.set(el.clientHeight);
      this.scrollTop.set(el.scrollTop);
      let viewport: ResizeObserver | undefined;
      if (typeof ResizeObserver !== 'undefined') {
        viewport = new ResizeObserver(() => {
          this.viewportH.set(el.clientHeight);
          this.measureRegionTop();
        });
        viewport.observe(el);
      }
      onCleanup(() => {
        el.removeEventListener('scroll', onScroll);
        viewport?.disconnect();
      });
    });

    // Invites render above the windowed lines; when they come or go, the lines move.
    afterRenderEffect({
      read: () => {
        this.invites(); // tracked: invites render above the windowed lines
        untracked(() => this.measureRegionTop());
      },
    });

    // Measure the rendered lines; stop measuring ones that left the window.
    afterRenderEffect({
      read: () => this.reconcileObserved(this.itemHosts()),
    });

    this.destroyRef.onDestroy(() => this.itemObserver?.disconnect());
  }

  /**
   * Where the windowed lines start inside the scroller. Read on resize and when the invites change,
   * not per scroll: the offset does not move when the list scrolls.
   */
  private measureRegionTop(): void {
    const el = this.scroller();
    const spacer = this.topSpacer()?.nativeElement;
    if (!el || !spacer) return;
    this.regionTop.set(
      spacer.getBoundingClientRect().top -
        el.getBoundingClientRect().top +
        el.scrollTop,
    );
  }

  /** The box to measure for one rendered line; a row's host is `display: contents`. */
  private measureTarget(host: Element): Element | null {
    return host.tagName === 'TRN-SIDEBAR-ROOM-ROW'
      ? host.firstElementChild
      : host;
  }

  private reconcileObserved(hosts: readonly ElementRef<Element>[]): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.itemObserver ??= new ResizeObserver((entries) =>
      this.onItemsResized(entries),
    );
    const seen = new Set<Element>();
    for (const { nativeElement } of hosts) {
      const key = nativeElement.getAttribute('data-sidebar-key');
      const target = this.measureTarget(nativeElement);
      if (!key || !target) continue;
      seen.add(target);
      if (!this.observed.has(target)) {
        this.observed.set(target, key);
        this.itemObserver.observe(target);
      }
    }
    for (const [target] of this.observed) {
      if (!seen.has(target)) {
        this.itemObserver.unobserve(target);
        this.observed.delete(target);
      }
    }
  }

  /** Record real heights, keeping the line at the top of the viewport where it is. */
  private onItemsResized(entries: readonly ResizeObserverEntry[]): void {
    const el = this.scroller();
    const prefix = untracked(this.prefix);
    let changed = false;
    for (const entry of entries) {
      const key = this.observed.get(entry.target);
      if (key === undefined) continue;
      const height =
        entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      if (height <= 0 || height === this.measured.get(key)) continue;
      this.measured.set(key, height);
      changed = true;
    }
    if (!changed) return;
    this.heightVersion.update((v) => v + 1);
    if (!el) return;
    // A measurement moves the estimate, and with it every unmeasured line above the fold, so
    // anchor on the line at the fold rather than adding up the lines that changed.
    const regionTop = untracked(this.regionTop);
    const from = untracked(this.scrollTop);
    const y = from - regionTop;
    if (y <= 0) return;
    const anchor = indexAtOffset(prefix, y);
    const to = regionTop + untracked(this.prefix)[anchor] + y - prefix[anchor];
    if (to === from) return;
    // Keep the same lines rendered while the pads take their new height. A browser with scroll
    // anchoring then holds the line at the fold by itself, and its scroll event brings the real
    // position back; writing it here as well would move the list twice.
    this.scrollTop.set(to);
    if (hasNativeScrollAnchoring()) return;
    // After the render: before it the scroller is its old height and clamps a position near the end.
    afterNextRender(
      () => {
        if (this.destroyRef.destroyed || untracked(this.scroller) !== el)
          return;
        el.scrollTop = untracked(this.scrollTop);
        this.scrollTop.set(el.scrollTop);
      },
      { injector: this.injector },
    );
  }
}
