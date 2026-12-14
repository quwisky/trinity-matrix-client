import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChildren,
} from '@angular/core';
import { roomsTranslator } from '../shared/rooms-translator';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import {
  TrnButton,
  TrnInput,
  TrnTabsImports,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnTooltip } from '@trinity/components/generic-content';
import { releaseInputTargetOnDestroy } from '@trinity/components/overlay';
import {
  matchesRoomFilter,
  normalizeRoomFilter,
} from '@trinity/data-access/room-library';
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
import {
  MatrixLinkDirective,
  type MatrixLinkClick,
} from '../matrix-link/matrix-link.directive';
import { MessageContextComponent } from '../message-context/message-context.component';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';
import { SidePanelComponent } from '../side-panel/side-panel.component';
import { TimelineMediaGate } from '../shared/timeline-media-gate';
import { TimelineScrollActivity } from '../shared/timeline-scroll-activity';

interface MonthGroup {
  /** The label, numbered among the groups that share it: a late timestamp can repeat a month. */
  readonly key: string;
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
 * The links tab lists the links of the room's text messages, each opening as it does in the
 * timeline. An unencrypted room's are read apart, so that tab has its own {@link state}.
 *
 * {@link query} narrows every tab to what was already read whose filename, link or sender
 * matches; it asks the homeserver nothing.
 *
 * An image opened from the grid steps through the grid's images. That viewer is the panel's,
 * not the tile's: a tile goes with its cell, as when the filter stops admitting it.
 */
@Component({
  selector: 'trn-room-media-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    SidePanelComponent,
    SidePanelEmptyComponent,
    MediaAttachmentComponent,
    MessageContextComponent,
    MatrixLinkDirective,
    UnencryptedMarkComponent,
    TrnTabsImports,
    TrnButton,
    TrnInput,
    TrnIconComponent,
    TrnTooltip,
  ],
  providers: [
    provideTranslocoScope('timeline'),
    TimelineScrollActivity,
    TimelineMediaGate,
    MediaViewerLauncher,
  ],
  host: { '(focusout)': 'release($event.relatedTarget)' },
  templateUrl: './room-media-panel.component.html',
  styleUrl: './room-media-panel.component.scss',
})
export class RoomMediaPanelComponent {
  /** Timestamps go through the app-wide format preference, never a DatePipe. */
  protected readonly fmt = inject(DateTimeFormatService);
  private readonly translate = roomsTranslator('timeline');
  private readonly runtime = inject(ConversationRuntime);
  private readonly attachments = this.runtime.attachments;
  private readonly gate = inject(TimelineMediaGate);
  private readonly cells = viewChildren<ElementRef<HTMLElement>>('cell');
  private observer: IntersectionObserver | null = null;
  /** The cells last reported beyond {@link NEAR_MARGIN}: those still near are only {@link KEPT}. */
  private readonly outside = new Set<Element>();
  private readonly viewer = inject(MediaViewerLauncher);
  private readonly needle = computed(() => normalizeRoomFilter(this.query()));
  private readonly onLinks = computed(() => this.tab() === 'links');
  /** What the tab's reading of the room's history has found, whatever the filter. */
  private readonly read = computed(() =>
    this.onLinks() ? this.attachments.links() : this.attachments.items(),
  );
  /** What has been read of the room's history and the filter admits. */
  private readonly shown = computed(() => {
    const needle = this.needle();
    const items = this.attachments.items();
    return needle
      ? items.filter((item) =>
          [item.media.filename, item.senderName, item.senderId].some((text) =>
            matchesRoomFilter(text, needle),
          ),
        )
      : items;
  });
  private readonly photos: MediaViewerSequence = {
    items: computed(() =>
      this.shown().filter(({ media }) => media.kind === 'image'),
    ),
    state: this.attachments.state,
    loadMore: () => this.attachments.loadMore(),
  };
  private readonly injector = inject(Injector);
  private shownFrom: HTMLElement | null = null;

  /** The grid cells within {@link NEAR_MARGIN} of the viewport, and those {@link KEPT}. */
  protected readonly near = signal<ReadonlySet<Element>>(new Set());
  protected readonly tab = signal<string | undefined>('media');
  /** What the reader typed into the filter, matched against filename, sender name and user id. */
  protected readonly query = signal('');
  /** Under an empty tab while filtering: only a finished read can say the room has no match. */
  protected readonly noMatch = computed(() => {
    const query = this.query().trim();
    if (this.state() !== 'done') {
      return this.translate()('timeline.roomMedia.noMatchSoFar', { query });
    }
    // A message that could not be decrypted may hold a match.
    return this.unreadable() > 0
      ? this.translate()('timeline.roomMedia.noMatchReadable', { query })
      : this.translate()('timeline.roomMedia.noMatchShared', { query });
  });
  /** An empty tab is the filter's doing. Not after a failure that read nothing: that says it alone. */
  protected readonly unmatched = computed(
    () =>
      this.needle() !== '' &&
      !(this.state() === 'failed' && this.read().length === 0),
  );
  /** Of the reading the tab shows. */
  protected readonly state = computed(() =>
    this.onLinks() ? this.attachments.linksState() : this.attachments.state(),
  );
  protected readonly unreadable = this.attachments.unreadable;
  /** Nothing to show yet, so the frame's skeleton stands in for the rows. */
  protected readonly loading = computed(
    () => this.state() === 'loading' && this.read().length === 0,
  );
  /** A read ended, so an empty tab is the room's answer rather than a wait or a failure. */
  protected readonly settled = computed(
    () => this.state() === 'more' || this.state() === 'done',
  );
  protected readonly files = computed(() =>
    this.shown().filter(
      ({ media }) => media.kind === 'file' || media.kind === 'audio',
    ),
  );
  /** One row a link: a message with several gives several. */
  protected readonly links = computed(() => {
    const needle = this.needle();
    return this.attachments
      .links()
      .flatMap((item) =>
        item.urls
          .filter(
            (url) =>
              !needle ||
              [url, item.senderName, item.senderId].some((text) =>
                matchesRoomFilter(text, needle),
              ),
          )
          .map((url) => ({ item, url })),
      );
  });
  /** Images and videos by month; the items arrive newest first, so the months do too. */
  protected readonly months = computed(() => {
    const groups: { key: string; label: string; items: AttachmentItem[] }[] =
      [];
    for (const item of this.shown()) {
      if (item.media.kind !== 'image' && item.media.kind !== 'video') continue;
      const label = this.fmt.month(item.ts, true);
      const last = groups.at(-1);
      if (last?.label === label) last.items.push(item);
      else {
        const nth = groups.filter((group) => group.label === label).length;
        groups.push({ key: `${label}#${nth}`, label, items: [item] });
      }
    }
    return groups as readonly MonthGroup[];
  });

  protected readonly openPhoto = (media: PresentedMediaReference) =>
    this.viewer.open(media, this.photos);

  readonly roomId = input.required<string>();
  /** A picked message the timeline cannot reach, shown in context; the list stays mounted, hidden, underneath. */
  readonly farTarget = input<string | null>(null);
  readonly selected = output<string>();
  readonly selectedThread = output<{ rootEventId: string; eventId: string }>();
  readonly farTargetClosed = output<void>();
  readonly matrixLink = output<MatrixLinkClick>();
  readonly dismissed = output<void>();

  constructor() {
    // Also when the conversation under an open panel is replaced, as on a new sign-in or a
    // URL that names another room: its attachments have not been read yet.
    effect(() => {
      if (this.attachments.state() === 'idle') {
        untracked(() => this.attachments.open());
      }
    });
    // An unencrypted room's links are read only once their tab is looked at.
    effect(() => {
      if (this.onLinks() && this.attachments.linksState() === 'idle') {
        untracked(() => this.attachments.loadMore(true));
      }
    });
    // On opening, and for each conversation that takes this one's place: a conversation that
    // arrives a moment after the old one left reads 'idle' both times, which the effect above
    // cannot tell apart.
    effect(() => {
      this.runtime.focused();
      untracked(() => {
        // Its photo belongs to the conversation that left.
        this.viewer.close();
        this.query.set('');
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
    this.attachments.loadMore(this.onLinks());
  }

  /**
   * Watch the grid's cells against the panel's scrolling body. Anew for each set of cells: the
   * body is another element after the frame's skeleton, and a tab's cells are new each time.
   */
  private watch(cells: readonly HTMLElement[]): void {
    this.observer?.disconnect();
    this.observer = null;
    this.outside.clear();
    const root = cells[0]?.closest<HTMLElement>('.side-panel__body--scroll');
    // Before the fallback: an enabled gate without a root starts no load at all.
    if (root) this.gate.connect(root);
    if (typeof IntersectionObserver === 'undefined') {
      this.near.set(new Set(cells));
      return;
    }
    this.near.update((near) => new Set(cells.filter((cell) => near.has(cell))));
    if (!root) return;
    this.observer = new IntersectionObserver(
      (entries) => this.onIntersection(entries),
      { root, rootMargin: NEAR_MARGIN },
    );
    for (const cell of cells) this.observer.observe(cell);
  }

  private onIntersection(entries: readonly IntersectionObserverEntry[]): void {
    const arrived: Element[] = [];
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) {
        this.outside.delete(target);
        arrived.push(target);
      } else {
        this.outside.add(target);
      }
    }
    this.release(null, arrived);
  }

  /**
   * Let go of the tiles outside the margin that nothing keeps any more. Nothing reports the end
   * of a reason, so every report of the observer asks again, and so does focus leaving an
   * element: `focusTarget` is where it goes, which `:focus` does not match yet.
   */
  protected release(
    focusTarget: EventTarget | null,
    arrived: readonly Element[] = [],
  ): void {
    const to = focusTarget instanceof Node ? focusTarget : null;
    const freed = [...this.outside].filter(
      (cell) =>
        this.near().has(cell) &&
        !cell.querySelector(KEPT) &&
        !cell.contains(to),
    );
    if (freed.length === 0 && arrived.length === 0) return;
    this.near.update((near) => {
      const next = new Set([...near, ...arrived]);
      for (const cell of freed) next.delete(cell);
      return next;
    });
  }

  protected showInChat(
    item: Pick<AttachmentItem, 'eventId' | 'threadRootId'>,
    from: HTMLElement,
  ): void {
    this.shownFrom = from;
    if (item.threadRootId) {
      this.selectedThread.emit({
        rootEventId: item.threadRootId,
        eventId: item.eventId,
      });
    } else {
      this.selected.emit(item.eventId);
    }
  }

  protected closeContext(): void {
    this.farTargetClosed.emit();
    const from = this.shownFrom;
    afterNextRender(() => from?.focus(), { injector: this.injector });
  }
}
