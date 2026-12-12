import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnIconButton } from '@trinity/components/controls';
import { RecentEmojiService } from '@trinity/data-access/media';
import { TrnTooltip } from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDropdownMenuImports,
  TrnDropdownMenuTrigger,
} from '@trinity/components/overlay';

/** Which optional actions the toolbar offers for a given message. */
export interface MessageToolbarCaps {
  canEdit: boolean;
  canDelete: boolean;
  /** Whether the current user may pin/unpin this message (room permission). */
  canPin: boolean;
  /** Whether this message is currently pinned (drives the Pin/Unpin label). */
  pinned: boolean;
  /** Whether to offer "Reply in thread" — false inside a thread. */
  canThread: boolean;
  /** Whether this message has text worth pulling into the composer as a quote. */
  canQuote: boolean;
  /** Offer "Add reaction" and "Reply"; false for an unsent message. */
  canRespond: boolean;
  /** Offer "Save image" / "Save video"; null for a message with no savable media. */
  saveMedia: 'image' | 'video' | null;
  /** Offer "Forward"; false for a message a forward cannot carry (a poll, say). */
  canForward: boolean;
  /** Offer "Add to my emoji": a sticker or custom emoji whose image is not in the personal pack yet. */
  addToEmoji?: boolean;
  /** Whether the current user sent this message; you cannot report your own. */
  isOwn?: boolean;
}

/** A single action a user triggers from the message toolbar. */
export type MessageAction =
  | { type: 'react'; key: string }
  /** Open the full emoji picker to react with any emoji (beyond the quick set). */
  | { type: 'react-more' }
  | { type: 'reply' }
  /** Pull this message's text into the composer as a `>` block to write around. Distinct
   *  from `reply`, which points at the event without bringing its words. */
  | { type: 'quote' }
  | { type: 'edit' }
  | { type: 'delete' }
  | { type: 'copy' }
  | { type: 'copy-link' }
  /** Save the message's image or video to the device. */
  | { type: 'save-media' }
  /** Open "Add to your emoji" with this sticker's image, or one of the message's emoji. */
  | { type: 'add-to-emoji' }
  | { type: 'view-source' }
  | { type: 'forward' }
  | { type: 'report' }
  | { type: 'pin' }
  | { type: 'thread' };

/** A small set of one-tap reactions offered by the picker. */
const QUICK_EMOJIS = ['👍', '❤️', '😂', '🎉', '😮', '😢'];

/** Per-instance id source so each row's reaction toggle → picker association
 * (aria-controls) is unique — the toolbar is rendered once per message row. */
let nextPickerId = 0;

/**
 * Discord-style floating action toolbar revealed when hovering a message. React,
 * Reply and Reply-in-thread stay inline; the remaining actions (Pin/Unpin, Copy,
 * Edit, Delete) collapse into an overflow "⋯" dropdown menu. Pin is offered only
 * when the user may edit the room's pinned events; Edit and Delete are gated to the
 * user's own messages.
 */
@Component({
  selector: 'trn-message-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  host: {
    '(pointerenter)': 'placeToolbar()',
    '(focusin)': 'placeToolbar()',
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
    '[class.toolbar-host--picker-below]': 'pickerBelow()',
  },
  imports: [
    TranslocoDirective,
    TrnIconButton,
    TrnIconComponent,
    TrnTooltip,
    TrnDropdownMenuImports,
  ],
  templateUrl: './message-toolbar.component.html',
  styleUrl: './message-toolbar.component.scss',
})
export class MessageToolbarComponent {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly recentEmoji = inject(RecentEmojiService);
  private readonly overflowOpen = signal(false);
  /** A plain field, not a signal: the open state last reported, to emit only on change. */
  private reportedOpen = false;

  readonly caps = input<MessageToolbarCaps>({
    canEdit: false,
    canDelete: false,
    canPin: false,
    pinned: false,
    canThread: true,
    canQuote: false,
    canRespond: true,
    saveMedia: null,
    canForward: true,
  });
  readonly action = output<MessageAction>();
  /**
   * Whether the quick reactions or the overflow menu is open. Both reach outside the row
   * (the reactions above or below the bar, the menu in an overlay), and the pointer can leave
   * the row on its way to them, so the row needs this to keep the lazily mounted toolbar
   * mounted and visible until they close.
   */
  readonly menuOpenChange = output<boolean>();

  /**
   * The overflow menu's trigger, exposed so the message row can open the SAME menu on
   * right-click and long-press; a second item list would drift from this one.
   */
  private readonly moreTrigger = viewChild(TrnDropdownMenuTrigger);

  readonly quickEmojis = QUICK_EMOJIS;
  readonly pickerOpen = signal(false);
  readonly pickerBelow = signal(false);
  /** Unique per instance: the toggle's aria-controls points at it. */
  readonly pickerId = `trn-reaction-picker-${nextPickerId++}`;

  constructor() {
    // The row mounts this toolbar on demand, usually from the same pointerenter that reveals
    // it, so it places itself as soon as it has a box rather than waiting for one.
    afterNextRender(() => this.placeToolbar());
  }

  /**
   * Open the overflow menu programmatically. Anchored to the "⋯" button, not the pointer,
   * so the menu has one predictable position and on touch does not land under the finger.
   */
  openMoreMenu(options: { focusFirstItem?: boolean } = {}): void {
    this.moreTrigger()?.open(options);
  }

  /**
   * Toggle quick reactions and choose the side with enough room in the nearest clipping
   * container. Grouping cannot answer this: virtualization can put a continuation at the
   * scrollport edge, while a group start can be the newest row at the bottom.
   */
  togglePicker(): void {
    if (this.pickerOpen()) {
      this.setPickerOpen(false);
      return;
    }

    this.setPickerOpen(true);
    requestAnimationFrame(() => this.placePicker());
  }

  setPickerOpen(open: boolean): void {
    this.pickerOpen.set(open);
    this.reportOpen();
  }

  setOverflowOpen(open: boolean): void {
    // One surface at a time: the menu replaces quick reactions rather than stacking on them.
    if (open) this.pickerOpen.set(false);
    this.overflowOpen.set(open);
    this.reportOpen();
  }

  /** Leaving the row no longer closes quick reactions, so a click anywhere else does. */
  onDocumentPointerDown(event: Event): void {
    if (
      this.pickerOpen() &&
      !this.element.nativeElement.contains(event.target as Node)
    ) {
      this.setPickerOpen(false);
    }
  }

  private reportOpen(): void {
    const open = this.pickerOpen() || this.overflowOpen();
    if (open === this.reportedOpen) return;
    this.reportedOpen = open;
    this.menuOpenChange.emit(open);
  }

  /** Clamp the raised toolbar to the real upper clipping edge before it is shown. */
  placeToolbar(): void {
    const host = this.element.nativeElement;
    const row = host.parentElement;
    if (!row) return;

    const bounds = this.verticalBounds(host);
    const rowTop = row.getBoundingClientRect().top;
    const raisedShift = -(host.getBoundingClientRect().height / 2 + 4);
    const clampedShift = Math.max(raisedShift, bounds.top - rowTop);
    host.style.setProperty(
      '--message-toolbar-translate-y',
      `${clampedShift}px`,
    );
  }

  private placePicker(): void {
    const host = this.element.nativeElement;
    const picker = host.querySelector<HTMLElement>('.toolbar__picker');
    if (!picker) return;

    const bounds = this.verticalBounds(host);
    const hostBox = host.getBoundingClientRect();
    const pickerHeight = picker.getBoundingClientRect().height + 4;
    const spaceAbove = hostBox.top - bounds.top;
    const spaceBelow = bounds.bottom - hostBox.bottom;
    this.pickerBelow.set(spaceAbove < pickerHeight && spaceBelow > spaceAbove);
  }

  private verticalBounds(host: HTMLElement): { top: number; bottom: number } {
    for (
      let parent = host.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      const overflow = getComputedStyle(parent).overflowY;
      if (/auto|scroll|hidden|clip/.test(overflow)) {
        const box = parent.getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      }
    }
    return { top: 0, bottom: window.innerHeight };
  }

  pick(emoji: string): void {
    this.recentEmoji.record(emoji);
    this.action.emit({ type: 'react', key: emoji });
    this.setPickerOpen(false);
  }

  /** Escalate from the quick set to the full emoji picker (handled by the host). */
  pickMore(): void {
    this.action.emit({ type: 'react-more' });
    this.setPickerOpen(false);
  }
}
