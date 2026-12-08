import {
  computed,
  inject,
  linkedSignal,
  untracked,
  type Signal,
} from '@angular/core';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { RoomShellStore } from './room-shell-store';
import {
  RoomSurfaceLifecycle,
  type RenderedRoomSurface,
} from './room-surface-lifecycle';

/** The phone layout's pane and panel-page slides, owned by the rooms page. */
export class ShellSlides {
  private readonly store = inject(RoomShellStore);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly roomSurfaces = inject(RoomSurfaceLifecycle);

  constructor(private readonly mobileMasterDetail: Signal<boolean>) {}

  /**
   * The compact pane switch sliding right now, which keeps the leaving pane rendered until
   * `.main` lands (`rooms.page.scss`). Null for a history traversal, whose edge swipe has
   * already drawn the same motion natively.
   */
  readonly paneSlide = linkedSignal<
    'list' | 'conversation',
    'open' | 'close' | null
  >({
    source: this.store.pane,
    computation: (pane, previous) => {
      if (
        !previous ||
        previous.source === pane ||
        !this.workspace.committedInApp ||
        !this.store.activeRoomId() ||
        // A tracked read: crossing md mid-slide must clear it, as no animation would end it.
        !this.mobileMasterDetail()
      ) {
        return null;
      }
      return pane === 'conversation' ? 'open' : 'close';
    },
  });

  /**
   * A panel page pushed over its room, or popped off it, slides the way a room does over its
   * list ({@link paneSlide}). Moving between pages, such as threads to a thread, happens in
   * place. Null for a history traversal, whose edge swipe draws the motion natively, and for a
   * page arriving with the room, which rides the room's own slide.
   */
  readonly panelSlide = linkedSignal<
    { readonly open: boolean; readonly room: string },
    'open' | 'close' | null
  >({
    source: computed(
      () => ({
        open: !!this.roomSurfaces.renderedSurface(),
        room: `${this.store.activeAccountId()} ${this.store.activeRoomId()}`,
      }),
      { equal: (a, b) => a.open === b.open && a.room === b.room },
    ),
    computation: (source, previous) => {
      if (
        !previous ||
        // Tracked, as in `paneSlide`: crossing md mid-slide must clear it.
        !this.mobileMasterDetail()
      ) {
        return null;
      }
      // Only crossing md re-runs this with the same source: a resize starts no slide.
      if (previous.source === source) return previous.value;
      if (
        // A page closed by a room change in place leaves at once, not over the new room.
        previous.source.room !== source.room ||
        !this.workspace.committedInApp ||
        untracked(this.paneSlide) !== null
      ) {
        return null;
      }
      return source.open ? 'open' : 'close';
    },
  });

  /** The panel on screen: the open one, or the one sliding off until its slide ends. */
  readonly shownSurface = linkedSignal<
    RenderedRoomSurface | null,
    RenderedRoomSurface | null
  >({
    source: () => this.roomSurfaces.renderedSurface(),
    computation: (surface, previous) =>
      surface ??
      (this.panelSlide() === 'close' ? (previous?.value ?? null) : null),
  });

  /** The shown panel is only sliding away; it takes no input. */
  readonly panelLeaving = computed(
    () => !!this.shownSurface() && !this.roomSurfaces.renderedSurface(),
  );

  /** Descendants' animations bubble here too; only `.main`'s own ends the slide. */
  onMainAnimationEnd(event: AnimationEvent): void {
    if (event.target === event.currentTarget) this.paneSlide.set(null);
    if (
      event.target instanceof Element &&
      event.target.hasAttribute('data-right-panel-surface')
    ) {
      this.panelSlide.set(null);
    }
  }
}
