import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { TrnButton, TrnTabsImports } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnTooltip } from '@trinity/components/generic-content';
import { releaseInputTargetOnDestroy } from '@trinity/components/overlay';
import {
  ConversationRuntime,
  type AttachmentItem,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import { type PresentedMediaReference } from '@trinity/data-access/media';
import { MediaAttachmentComponent } from '../media-attachment/media-attachment.component';
import {
  MediaViewerLauncher,
  type MediaViewerSequence,
} from '../media-attachment/media-viewer-launcher';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';
import { SidePanelComponent } from '../side-panel/side-panel.component';
import { TimelineMediaGate } from '../shared/timeline-media-gate';
import { TimelineScrollActivity } from '../shared/timeline-scroll-activity';

interface MonthGroup {
  readonly label: string;
  readonly items: readonly AttachmentItem[];
}

/** How far beyond the panel's viewport a tile keeps its thumbnail: half its height above and below. */
const NEAR_MARGIN = '50% 0px';

/**
 * What keeps a tile that scrolled away: a video the reader started (loading or in its player),
 * which would stop, and keyboard focus, which would be lost with the element.
 */
const KEPT = 'video, [aria-busy="true"], :focus';

/**
 * The room's images and videos as a grid and its files as a list, newest first, read from
 * the room's history by Conversation Runtime. Each one opens, plays or downloads as it does
 * in the timeline, and can be shown in the chat: {@link selected} carries a message of the
 * room's main timeline, {@link selectedThread} one inside a thread.
 *
 * A tile shows its thumbnail only while it is {@link near} the panel's viewport: in an encrypted
 * room a thumbnail can be the whole original, downloaded, decrypted and pinned in memory. A tile
 * that scrolls away gives its thumbnail back to the media cache, and one still loading is
 * cancelled, which the attachment does only under an enabled {@link TimelineMediaGate}. The gate
 * is never told a scroll speed here, so it holds nothing back.
 *
 * An image opened from the grid steps through the grid's images. That viewer is the panel's,
 * not the tile's: a new attachment re-renders the month it lands in, tiles included.
 */
@Component({
  selector: 'trn-room-media-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SidePanelComponent,
    SidePanelEmptyComponent,
    MediaAttachmentComponent,
    UnencryptedMarkComponent,
    TrnTabsImports,
    TrnButton,
    TrnIconComponent,
    TrnTooltip,
  ],
  providers: [TimelineScrollActivity, TimelineMediaGate, MediaViewerLauncher],
  templateUrl: './room-media-panel.component.html',
  styleUrl: './room-media-panel.component.scss',
})
export class RoomMediaPanelComponent {
  /** Timestamps go through the app-wide format preference, never a DatePipe. */
  protected readonly fmt = inject(DateTimeFormatService);
  private readonly runtime = inject(ConversationRuntime);
  private readonly attachments = this.runtime.attachments;
  private readonly gate = inject(TimelineMediaGate);
  private readonly cells = viewChildren<ElementRef<HTMLElement>>('cell');
  private observer: IntersectionObserver | null = null;
  private readonly viewer = inject(MediaViewerLauncher);
  private readonly photos: MediaViewerSequence = {
    items: computed(() =>
      this.attachments.items().filter(({ media }) => media.kind === 'image'),
    ),
    state: this.attachments.state,
    loadMore: () => this.attachments.loadMore(),
  };

  /** The grid cells within {@link NEAR_MARGIN} of the viewport, and those {@link KEPT}. */
  protected readonly near = signal<ReadonlySet<Element>>(new Set());
  protected readonly tab = signal<string | undefined>('media');
  protected readonly state = this.attachments.state;
  protected readonly unreadable = this.attachments.unreadable;
  /** Nothing to show yet, so the frame's skeleton stands in for the rows. */
  protected readonly loading = computed(
    () => this.state() === 'loading' && this.attachments.items().length === 0,
  );
  /** A read ended, so an empty tab is the room's answer rather than a wait or a failure. */
  protected readonly settled = computed(
    () => this.state() === 'more' || this.state() === 'done',
  );
  protected readonly files = computed(() =>
    this.attachments
      .items()
      .filter(({ media }) => media.kind === 'file' || media.kind === 'audio'),
  );
  /** Images and videos by month; the items arrive newest first, so the months do too. */
  protected readonly months = computed(() => {
    const groups: { label: string; items: AttachmentItem[] }[] = [];
    for (const item of this.attachments.items()) {
      if (item.media.kind !== 'image' && item.media.kind !== 'video') continue;
      const label = this.fmt.month(item.ts, true);
      const last = groups.at(-1);
      if (last?.label === label) last.items.push(item);
      else groups.push({ label, items: [item] });
    }
    return groups as readonly MonthGroup[];
  });

  protected readonly openPhoto = (media: PresentedMediaReference) =>
    this.viewer.open(media, this.photos);

  readonly selected = output<string>();
  readonly selectedThread = output<{ rootEventId: string; eventId: string }>();
  readonly dismissed = output<void>();

  constructor() {
    // Also when the conversation under an open panel is replaced, as on a new sign-in or a
    // URL that names another room: its attachments have not been read yet.
    effect(() => {
      if (this.state() === 'idle') untracked(() => this.attachments.open());
    });
    // On opening, and for each conversation that takes this one's place: a conversation that
    // arrives a moment after the old one left reads 'idle' both times, which the effect above
    // cannot tell apart.
    effect(() => {
      this.runtime.focused();
      untracked(() => {
        // Its photo belongs to the conversation that left.
        this.viewer.close();
        this.attachments.open();
      });
    });
    this.gate.setEnabled(true);
    effect(() => {
      const cells = this.cells().map((cell) => cell.nativeElement);
      untracked(() => this.watch(cells));
    });
    inject(DestroyRef).onDestroy(() => this.observer?.disconnect());
    releaseInputTargetOnDestroy();
  }

  protected loadMore(): void {
    this.attachments.loadMore();
  }

  /**
   * Watch the grid's cells against the panel's scrolling body. Anew for each set of cells: the
   * body is another element after the frame's skeleton, and a tab's cells are new each time.
   */
  private watch(cells: readonly HTMLElement[]): void {
    this.observer?.disconnect();
    this.observer = null;
    if (typeof IntersectionObserver === 'undefined') {
      this.near.set(new Set(cells));
      return;
    }
    this.near.update((near) => new Set(cells.filter((cell) => near.has(cell))));
    const root = cells[0]?.closest<HTMLElement>('.side-panel__body--scroll');
    if (!root) return;
    this.gate.connect(root);
    this.observer = new IntersectionObserver(
      (entries) => this.onIntersection(entries),
      { root, rootMargin: NEAR_MARGIN },
    );
    for (const cell of cells) this.observer.observe(cell);
  }

  private onIntersection(entries: readonly IntersectionObserverEntry[]): void {
    this.near.update((near) => {
      const next = new Set(near);
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) next.add(target);
        else if (!target.querySelector(KEPT)) next.delete(target);
      }
      return next;
    });
  }

  protected showInChat(item: AttachmentItem): void {
    if (item.threadRootId) {
      this.selectedThread.emit({
        rootEventId: item.threadRootId,
        eventId: item.eventId,
      });
    } else {
      this.selected.emit(item.eventId);
    }
  }
}
