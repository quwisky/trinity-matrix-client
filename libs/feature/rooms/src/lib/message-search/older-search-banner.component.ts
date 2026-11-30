import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { formatNumber } from '@angular/common';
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

const ACTION_LABELS: Record<ScanState, string | null> = {
  idle: 'Search older messages',
  scanning: 'Stop',
  stopped: 'Continue',
  failed: 'Try again',
  done: null,
};

/**
 * The encrypted-room banner of the search panel: how much of the room has been searched,
 * and the button that starts, stops or resumes reading older messages.
 */
@Component({
  selector: 'trn-older-search-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BannerComponent, TrnButton, TrnIconComponent],
  templateUrl: './older-search-banner.component.html',
})
export class OlderSearchBannerComponent {
  private readonly fmt = inject(DateTimeFormatService);
  private readonly locale = inject(LOCALE_ID);

  /**
   * The progress the status line shows. A live region reads every text change aloud, so
   * a running scan updates it on a new step, not on every page.
   */
  private readonly shown = linkedSignal<
    Omit<OlderMessageSearch, 'hits'>,
    Omit<OlderMessageSearch, 'hits'>
  >({
    source: () => this.scan(),
    computation: (next, previous) => {
      const held = previous?.value;
      const sameStep =
        held?.state === 'scanning' &&
        next.state === 'scanning' &&
        // The first page gives the line its date; it does not wait for a step.
        (held.reachedTs === null) === (next.reachedTs === null) &&
        Math.floor(held.scanned / ANNOUNCE_STEP) ===
          Math.floor(next.scanned / ANNOUNCE_STEP);
      return sameStep ? held : next;
    },
  });

  protected readonly status = computed(() => {
    const { state, reachedTs, scanned } = this.shown();
    switch (state) {
      case 'idle':
        return `Encrypted room — searching the ${this.messages(this.loaded(), ' loaded')} only.`;
      case 'failed':
        return 'Could not read older messages.';
      case 'done':
        return `Searched the whole room · ${this.messages(scanned)}.`;
      default:
        return reachedTs === null
          ? 'Searching older messages…'
          : `Searched back to ${this.fmt.dateOnly(reachedTs)} · ${this.messages(scanned)}`;
    }
  });

  protected readonly unreadableLine = computed(() => {
    const count = this.scan().unreadable;
    return count
      ? `${this.messages(count)} could not be decrypted on this device.`
      : null;
  });

  protected readonly action = computed(() => ACTION_LABELS[this.scan().state]);

  /** The scan's progress; its hits are the panel's, not the banner's. */
  readonly scan = input.required<Omit<OlderMessageSearch, 'hits'>>();
  /** How many messages the room has loaded, searched before any scan. */
  readonly loaded = input(0);

  readonly start = output<void>();
  readonly stop = output<void>();

  protected act(): void {
    if (this.scan().state === 'scanning') {
      this.stop.emit();
    } else {
      this.start.emit();
    }
  }

  private messages(count: number, adjective = ''): string {
    const noun = count === 1 ? 'message' : 'messages';
    return `${formatNumber(count, this.locale)}${adjective} ${noun}`;
  }
}
