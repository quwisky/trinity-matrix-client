import {
  Injector,
  afterNextRender,
  effect,
  inject,
  untracked,
  type Signal,
} from '@angular/core';
import type { RenderedRoomSurface } from './room-surface-lifecycle';

/** Focus for the Room surface slot, owned by `RoomSurfaceLifecycle`. */
export class RoomPanelFocus {
  private readonly injector = inject(Injector);

  constructor(
    private readonly renderedSurface: Signal<RenderedRoomSurface | null>,
    private readonly membersAreDrawer: Signal<boolean>,
    private readonly compactConversation: Signal<boolean>,
  ) {
    this.manageFocus();
  }

  /** Own focus for the slot without overriding focus claimed by a newer interaction. */
  private manageFocus(): void {
    if (typeof document === 'undefined') return;
    let trigger: HTMLElement | null = null;
    let previous: RenderedRoomSurface | null = null;
    effect(() => {
      const panel = this.renderedSurface();
      const isDrawer = this.membersAreDrawer();
      // Below md the panel is a page and its opener goes inert under it.
      const isPage = this.compactConversation();
      untracked(() => {
        const oldPanel = previous;
        previous = panel;
        if (panel) {
          trigger ??= this.activeElementOutsidePanel();
          if (oldPanel) {
            this.focusPanelAfterRender(panel, null, isPage);
          } else if ((panel.kind === 'members' && isDrawer) || isPage) {
            this.focusPanelAfterRender(panel, trigger, isPage);
          }
          return;
        }
        // A page restored by a reload or a link has no opener: the room's main takes focus.
        const target =
          trigger ??
          (isPage && oldPanel
            ? (document
                .querySelector('[data-right-panel-slot]')
                ?.closest<HTMLElement>('main') ?? null)
            : null);
        trigger = null;
        if (!target) return;
        afterNextRender(
          () => {
            if (
              this.renderedSurface() === null &&
              target.isConnected &&
              // A page sliding off still holds the focus its Back button had.
              (document.activeElement === document.body ||
                !!document.activeElement?.closest('[data-right-panel-surface]'))
            ) {
              target.focus();
            }
          },
          { injector: this.injector },
        );
      });
    });
  }

  private focusPanelAfterRender(
    panel: RenderedRoomSurface,
    openingTrigger: HTMLElement | null = null,
    page = false,
  ): void {
    afterNextRender(
      () => {
        const current = this.renderedSurface();
        if (
          !current ||
          !sameRenderedSurface(current, panel) ||
          (document.activeElement !== document.body &&
            document.activeElement !== openingTrigger)
        ) {
          return;
        }
        // A page without a marked target takes focus on its header's Back button.
        const target =
          document.querySelector<HTMLElement>(
            '[data-right-panel-slot] [data-right-panel-focus]',
          ) ??
          (page
            ? document.querySelector<HTMLElement>(
                '[data-right-panel-slot] [data-right-panel-surface] trn-side-panel-header button',
              )
            : null);
        if (target?.isConnected) target.focus();
      },
      { injector: this.injector },
    );
  }

  private activeElementOutsidePanel(): HTMLElement | null {
    const active = document.activeElement;
    return active instanceof HTMLElement &&
      active !== document.body &&
      !active.closest('[data-right-panel-surface]')
      ? active
      : null;
  }
}

function sameRenderedSurface(
  left: RenderedRoomSurface,
  right: RenderedRoomSurface,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'thread' && right.kind === 'thread') {
    return left.rootEventId === right.rootEventId;
  }
  return true;
}
