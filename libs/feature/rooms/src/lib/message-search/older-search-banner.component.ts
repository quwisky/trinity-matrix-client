import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { roomsTranslator } from '../shared/rooms-translator';
import { provideTranslocoScope } from '@jsverse/transloco';
import type {
  OlderMessageSearch,
  ScanState,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import { BannerComponent } from '@trinity/components/generic-content';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';

/** While scanning, the status line moves on once per this many messages read. */
const ANNOUNCE_STEP = 1_000;

/** What the status line shows, held so a live region is not re-read on every change. */
type Shown = Omit<OlderMessageSearch, 'hits'> & { readonly room: string };

const ACTION_KEYS: Record<ScanState, string | null> = {
  idle: 'timeline.search.older.action.idle',
  scanning: 'timeline.search.older.action.scanning',
  stopped: 'timeline.search.older.action.stopped',
  failed: 'timeline.search.older.action.failed',
  done: null,
};

/**
 * The encrypted-room banner of the search panel: how much of the room has been searched,
 * and the button that starts, stops or resumes reading older messages.
 */
@Component({
  selector: 'trn-older-search-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [BannerComponent, TrnButton, TrnIconComponent],
  templateUrl: './older-search-banner.component.html',
  styleUrl: './older-search-banner.component.scss',
})
export class OlderSearchBannerComponent {
  private readonly fmt = inject(DateTimeFormatService);
  private readonly injector = inject(Injector);
  private readonly translate = roomsTranslator('timeline');
  private readonly actionButton =
    viewChild<ElementRef<HTMLButtonElement>>('actionButton');
  private readonly statusLine =
    viewChild.required<ElementRef<HTMLElement>>('statusLine');

  /**
   * The progress the status line shows. A live region reads every text change aloud, so
   * a running scan updates it on a new step, not on every page, and a settled one only on
   * a new state: new messages still join it, and its count may lag by a few.
   */
  private readonly shown = linkedSignal<Shown, Shown>({
    source: () => ({ ...this.scan(), room: this.room() }),
    computation: (next, previous) => {
      const held = previous?.value;
      const sameStep =
        held?.room === next.room &&
        held.state === next.state &&
        (next.state !== 'scanning' ||
          // The first page gives the line its date; it does not wait for a step.
          ((held.reachedTs === null) === (next.reachedTs === null) &&
            Math.floor(held.scanned / ANNOUNCE_STEP) ===
              Math.floor(next.scanned / ANNOUNCE_STEP)));
      return sameStep ? held : next;
    },
  });

  /** Kept out of the live region: it follows the loaded count without being read aloud. */
  protected readonly idleLine = computed(() =>
    this.scan().state === 'idle'
      ? this.translate()(
          'timeline.search.older.idle',
          this.counted(this.loaded()),
        )
      : null,
  );

  protected readonly status = computed(() => {
    const { state, reachedTs, scanned } = this.shown();
    switch (state) {
      case 'idle':
        return '';
      case 'failed':
        return this.translate()('timeline.search.older.failed');
      case 'done':
        return this.translate()(
          'timeline.search.older.done',
          this.counted(scanned),
        );
      default:
        return reachedTs === null
          ? this.translate()('timeline.search.older.searching')
          : this.translate()('timeline.search.older.reached', {
              ...this.counted(scanned),
              date: this.fmt.dateOnly(reachedTs),
            });
    }
  });

  protected readonly unreadableLine = computed(() => {
    const count = this.scan().unreadable;
    return count
      ? this.translate()(
          'timeline.search.older.unreadable',
          this.counted(count),
        )
      : null;
  });

  protected readonly action = computed(() => {
    const key = ACTION_KEYS[this.scan().state];
    return key ? this.translate()(key) : null;
  });

  /** The scan's progress; its hits are the panel's, not the banner's. */
  readonly scan = input.required<Omit<OlderMessageSearch, 'hits'>>();
  /** How many messages the room has loaded, searched before any scan. */
  readonly loaded = input(0);
  /** The room searched; a scan in another room does not wait for this one's next step. */
  readonly room = input('');

  readonly start = output<void>();
  readonly stop = output<void>();

  constructor() {
    // Runs before the view drops the button, so whether it held focus is still readable.
    effect(() => {
      if (this.action()) return;
      const button = untracked(this.actionButton)?.nativeElement;
      if (button && button === document.activeElement) {
        afterNextRender(() => this.statusLine().nativeElement.focus(), {
          injector: this.injector,
        });
      }
    });
  }

  protected act(): void {
    if (this.scan().state === 'scanning') {
      this.stop.emit();
    } else {
      this.start.emit();
    }
  }

  /** `count` picks the plural; `number` is it in the reader's number format. */
  private counted(count: number): { count: number; number: string } {
    const number = new Intl.NumberFormat(
      this.fmt.prefs().locales as string[] | undefined,
    ).format(count);
    return { count, number };
  }
}
