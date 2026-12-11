import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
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
import type { MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import { MessageContextComponent } from '../message-context/message-context.component';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';
import { SidePanelComponent } from '../side-panel/side-panel.component';

interface MonthGroup {
  readonly label: string;
  readonly items: readonly AttachmentItem[];
}

/**
 * The room's images and videos as a grid and its files as a list, newest first, read from
 * the room's history by Conversation Runtime. Each one opens, plays or downloads as it does
 * in the timeline, and can be shown in the chat: {@link selected} carries a message of the
 * room's main timeline, {@link selectedThread} one inside a thread.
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
    MessageContextComponent,
    UnencryptedMarkComponent,
    TrnTabsImports,
    TrnButton,
    TrnIconComponent,
    TrnTooltip,
  ],
  providers: [MediaViewerLauncher],
  templateUrl: './room-media-panel.component.html',
  styleUrl: './room-media-panel.component.scss',
})
export class RoomMediaPanelComponent {
  /** Timestamps go through the app-wide format preference, never a DatePipe. */
  protected readonly fmt = inject(DateTimeFormatService);
  private readonly runtime = inject(ConversationRuntime);
  private readonly attachments = this.runtime.attachments;
  private readonly viewer = inject(MediaViewerLauncher);
  private readonly photos: MediaViewerSequence = {
    items: computed(() =>
      this.attachments.items().filter(({ media }) => media.kind === 'image'),
    ),
    state: this.attachments.state,
    loadMore: () => this.attachments.loadMore(),
  };
  private readonly injector = inject(Injector);
  private shownFrom: HTMLElement | null = null;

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
    releaseInputTargetOnDestroy();
  }

  protected loadMore(): void {
    this.attachments.loadMore();
  }

  protected showInChat(item: AttachmentItem, from: HTMLElement): void {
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
