import { Injectable, inject } from '@angular/core';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { RecentEmojiService } from '@trinity/data-access/media';
import {
  DateTimeFormatService,
  HapticsService,
} from '@trinity/platform-native';
import { hasUsableTimestamp } from '@trinity/util/matrix';
import {
  TrnSurfaceService,
  type TrnActionSheetRef,
  type ActionSheetButton,
} from '@trinity/components/overlay';
import {
  type MessageLongPressContext,
  type MessageRowAction,
  type MessageRowCaps,
} from '../message-row/message-row.component';
import { MessageSheetViewportSession } from './message-sheet-viewport-session';

/**
 * The one-tap reactions the sheet offers, mirroring the hover toolbar's quick set. Restated
 * because the toolbar's constant is private and the two surfaces may diverge.
 */
const QUICK_SHEET_REACTIONS = ['👍', '❤️', '😂', '🎉', '😮', '😢'] as const;

/**
 * The action variants carrying nothing but their `type`.
 *
 * `react` needs a `key` and `jump` needs an `id`; building either from a bare type string
 * yields a half-formed action that a cast would let compile. Excluding them makes that a
 * type error here.
 *
 * Two limits before extending `MessageRowAction`:
 *
 *  - `dispatch({ type })` with a union-typed discriminant typechecks through TypeScript's
 *    discriminant cross-product expansion, which is CAPPED AT 25 combinations. The union has
 *    16 payload-free members; the 26th turns this line into a baffling "not assignable to
 *    type '{ type: … }'" error with no mention of the cap.
 *  - Exclusion is by REQUIRED property name. A future `{ type: 'react'; key?: string }` would
 *    survive `Exclude` and silently reopen the gap this closes.
 */
type PayloadFreeAction = Exclude<
  MessageRowAction,
  { key: string } | { id: string }
>;

/**
 * A message's actions for the long press on a phone or tablet: a bottom sheet, or a menu beside
 * the row where one fits.
 *
 * A service, not the pressed component: a row is destroyed by a redaction, an edit, the
 * local-echo id swap or scrolling out of the list's window behind the backdrop, and an
 * `output()` on a destroyed component is a SILENT no-op. So the caller hands over a `dispatch`
 * function closing over the pressed row (`message-list-sheet.spec.ts` removes the row first).
 *
 * `open` and `close` take an owner: the room timeline and the thread view each host a list, and
 * they outlive each other in either order. A consumer can only dismiss the sheet it opened, so
 * both call `close` unconditionally from teardown: the overlay lives outside the router outlet
 * and survives the route change that destroys its opener.
 */
@Injectable({ providedIn: 'root' })
export class MessageActionSheetService {
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly recentEmoji = inject(RecentEmojiService);
  private readonly fmt = inject(DateTimeFormatService);
  private readonly haptics = inject(HapticsService);
  private readonly translate = injectRoomsTranslate();
  private ref: TrnActionSheetRef | null = null;
  private owner: object | null = null;
  private viewport: MessageSheetViewportSession | null = null;

  /**
   * Offer the pressed row's actions, dispatching the chosen one through `dispatch`.
   *
   * `caps` decides what is on offer, as for the hover toolbar; building the list from the
   * overflow menu would drop Reply, Reply in thread and the reactions, which are the bar's
   * own buttons. `owner` is the consumer opening it, and the only one that may close it.
   */
  open(
    owner: object,
    caps: MessageRowCaps,
    dispatch: (action: MessageRowAction) => void,
    context?: MessageLongPressContext,
    timestamp?: number,
  ): void {
    let viewport: MessageSheetViewportSession | null = null;
    const run = (action: MessageRowAction) => {
      // TrnActionListComponent closes before invoking a handler. Whether `closed` emits
      // synchronously or on the next turn, this captured session restores before the action
      // edits, redacts, or replaces the anchor.
      viewport?.release();
      if (this.viewport === viewport) {
        this.viewport = null;
      }
      dispatch(action);
    };
    const act = (type: PayloadFreeAction['type']) => () => run({ type });

    const buttons: ActionSheetButton[] = [];
    if (caps.canRespond) {
      buttons.push({
        text: this.translate('timeline.toolbar.reply'),
        icon: 'reply',
        testId: 'sheet-reply',
        handler: act('reply'),
      });
    }
    if (caps.canThread) {
      buttons.push({
        text: this.translate('timeline.toolbar.replyInThread'),
        icon: 'messages-square',
        testId: 'sheet-thread',
        handler: act('thread'),
      });
    }
    if (caps.canRespond) {
      buttons.push({
        // The escape hatch from the six-emoji strip: `react-more` is raised nowhere else, and
        // the hover bar is never revealed on a mobile OS.
        text: this.translate('timeline.sheet.moreReactions'),
        icon: 'smile',
        testId: 'sheet-react-more',
        handler: act('react-more'),
        reactionTile: true,
      });
    }
    if (caps.editable) {
      buttons.push({
        text: this.translate('timeline.toolbar.edit'),
        icon: 'pencil',
        testId: 'sheet-edit',
        handler: act('edit'),
      });
    }
    // Reply, Reply in thread and Edit make the first group; the rest start a second one.
    const rest = buttons.length;
    if (caps.deletable) {
      buttons.push({
        text: this.translate('timeline.toolbar.delete'),
        icon: 'trash-2',
        variant: 'danger',
        separatorBefore: true,
        testId: 'sheet-delete',
        handler: act('delete'),
      });
    }
    if (caps.canQuote) {
      buttons.push({
        text: this.translate('timeline.toolbar.quote'),
        icon: 'quote',
        testId: 'sheet-quote',
        handler: act('quote'),
      });
    }
    if (caps.canPin) {
      buttons.push({
        text: caps.pinned
          ? this.translate('timeline.toolbar.unpin')
          : this.translate('timeline.toolbar.pin'),
        icon: 'pin',
        testId: 'sheet-pin',
        handler: act('pin'),
      });
    }
    buttons.push(
      {
        text: this.translate('timeline.toolbar.copyText'),
        icon: 'copy',
        testId: 'sheet-copy',
        handler: act('copy'),
      },
      {
        text: this.translate('timeline.toolbar.copyLink'),
        icon: 'link',
        testId: 'sheet-copy-link',
        handler: act('copy-link'),
      },
      ...(caps.saveMedia
        ? [
            {
              text:
                caps.saveMedia === 'image'
                  ? this.translate('timeline.toolbar.saveImage')
                  : this.translate('timeline.toolbar.saveVideo'),
              icon: 'download' as const,
              testId: 'sheet-save-media',
              handler: act('save-media'),
            },
          ]
        : []),
      ...(caps.addToEmoji
        ? [
            {
              text: this.translate('timeline.toolbar.addToEmoji'),
              icon: 'smile' as const,
              testId: 'sheet-add-to-emoji',
              handler: act('add-to-emoji'),
            },
          ]
        : []),
      ...(caps.canForward
        ? [
            {
              text: this.translate('timeline.toolbar.forward'),
              icon: 'forward' as const,
              testId: 'sheet-forward',
              handler: act('forward'),
            },
          ]
        : []),
      {
        text: this.translate('timeline.toolbar.viewSource'),
        icon: 'code',
        testId: 'sheet-view-source',
        handler: act('view-source'),
      },
      ...(caps.isOwn
        ? []
        : [
            {
              text: this.translate('timeline.toolbar.report'),
              icon: 'flag' as const,
              testId: 'sheet-report',
              handler: act('report'),
            },
          ]),
    );
    if (rest > 0) {
      buttons[rest] = { ...buttons[rest], cardBefore: true };
    }
    buttons.push({
      text: this.translate('timeline.sheet.cancel'),
      role: 'cancel',
    });

    this.dismiss();
    this.owner = owner;
    this.haptics.gestureCommitted();
    const ref = this.surfaces.openActions(
      {
        // The row's time is hover-only on a grouped message, so a touch screen has no other way
        // to read it.
        header:
          timestamp !== undefined && hasUsableTimestamp(timestamp)
            ? this.fmt.dateTime(timestamp)
            : undefined,
        buttons,
        reactions: (caps.canRespond ? QUICK_SHEET_REACTIONS : []).map(
          (key) => ({
            key,
            handler: () => {
              this.recentEmoji.record(key);
              run({ type: 'react', key });
            },
          }),
        ),
      },
      {
        ariaLabel: this.translate('timeline.toolbar.label'),
        anchor: context?.anchor,
      },
    );
    this.ref = ref;
    // Only a bottom sheet covers the timeline; a menu beside the row needs no clearance.
    if (context && ref.presentation === 'sheet') {
      viewport = new MessageSheetViewportSession(context, () => ref.surface);
      this.viewport = viewport;
      viewport.start();
    }

    // Let go once the sheet closes ITSELF (pick, backdrop tap, Escape); otherwise the dead
    // ref keeps the handlers, `dispatch` closure and so the row alive. Compared against the
    // captured local, not by identity: `open()` may have replaced it, and `TrnDialogRef`'s
    // identity carries no meaning.
    ref.closed.subscribe(() => {
      viewport?.release();
      if (this.ref === ref) {
        this.ref = null;
        this.owner = null;
        if (this.viewport === viewport) {
          this.viewport = null;
        }
      }
    });
  }

  /**
   * Dismiss the sheet, if `owner` is the consumer that opened it. A no-op otherwise: both
   * consumers call this from teardown and room change, and must not shut the other's sheet.
   */
  close(owner: object): void {
    if (this.owner === owner) {
      this.dismiss();
    }
  }

  /** Shut whatever is open, whoever opened it. Only `open` may do that. */
  private dismiss(): void {
    this.viewport?.release();
    this.viewport = null;
    this.ref?.close();
    this.ref = null;
    this.owner = null;
  }
}
