import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
} from '@angular/core';
import { type TrnIconName } from '@trinity/components/foundations';
import { roomsTranslator } from '../shared/rooms-translator';
import { SidePanelHeaderComponent } from './side-panel-header.component';

/**
 * The frame every right-hand room panel shares: the header, an optional field strip
 * (`[sidePanelStrip]`), a body and an optional footer (`[sidePanelFooter]`). It paints the
 * sidebar surface; the slot that hosts it owns the width, the start border and the bottom inset.
 */
@Component({
  selector: 'trn-side-panel',
  imports: [SidePanelHeaderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './side-panel.component.html',
  styleUrl: './side-panel.component.scss',
})
export class SidePanelComponent {
  /** The panel's name. Not `title`: a static `title` attribute is also a native tooltip. */
  readonly heading = input.required<string>();
  readonly subtitle = input('');
  readonly icon = input<TrnIconName | null>(null);
  /** Unset reads "Close". */
  readonly closeLabel = input<string>();
  readonly closeTestId = input('side-panel-close');
  /** Marks the close button as the element the panel focuses when it opens. */
  readonly focusClose = input(false);
  /** The settings reuse of the member list has no panel to close, so no header. */
  readonly showHeader = input(true);
  /**
   * Whether the body scrolls and insets its rows. Off for a panel whose content is its own
   * scroller, such as the windowed member list or the thread's timeline.
   */
  readonly scroll = input(true);
  /** Shows three skeleton rows in place of the body while the panel's rows load. */
  readonly loading = input(false);
  /** Names the loading state for assistive technology, such as "Loading pinned messages". */
  readonly loadingLabel = input<string>();
  readonly closed = output<void>();

  private readonly translate = roomsTranslator();
  protected readonly loadingName = computed(
    () => this.loadingLabel() ?? this.translate()('rooms.sidePanel.loading'),
  );

  /** Name and line widths of the three skeleton rows, in percent. */
  protected readonly skeleton = [
    [40, 85],
    [30, 70],
    [45, 60],
  ] as const;

  /**
   * Fills the status region a beat after it appears: a live region inserted with its text
   * already in it is often not announced.
   */
  protected readonly loadingAnnouncement = signal('');

  constructor() {
    effect((onCleanup) => {
      this.loadingAnnouncement.set('');
      if (!this.loading()) {
        return;
      }
      const label = this.loadingName();
      const timer = setTimeout(() => this.loadingAnnouncement.set(label), 100);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
