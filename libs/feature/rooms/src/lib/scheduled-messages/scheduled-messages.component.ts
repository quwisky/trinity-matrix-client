import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { BannerComponent } from '@trinity/components/generic-content';
import { TrnToastService } from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ConversationKey,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  EMPTY,
  type Observable,
  Subject,
  catchError,
  defer,
  map,
  retry,
  switchMap,
  timer,
} from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { ScheduleMessageService } from './schedule-message.service';

/** How long after a failed read of the list it is read again; doubles with each retry. */
const RETRY_MS = 5000;
const RETRIES = 3;
/** How long after a message was due the list is read; doubles while the message stays in it. */
const OVERDUE_MS = 1000;
const MAX_OVERDUE_MS = 30_000;
/** The longest `setTimeout` takes before it fires at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
let nextList = 0;

/** The account's scheduled messages in the open room, above its composer. */
@Component({
  selector: 'trn-scheduled-messages',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [TranslocoDirective, BannerComponent, TrnButton, TrnIconComponent],
  templateUrl: './scheduled-messages.component.html',
  // A message sent or cancelled on another device leaves the list silently. A phone that
  // resumes the app shows the page again without giving the window focus.
  host: {
    '(window:focus)': 'refreshOpenRoom()',
    '(document:visibilitychange)': 'refreshOpenRoom()',
  },
})
export class ScheduledMessagesComponent {
  private readonly scheduled = inject(ScheduledMessages);
  private readonly scheduleDialog = inject(ScheduleMessageService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly translate = injectRoomsTranslate();
  protected readonly fmt = inject(DateTimeFormatService);

  readonly accountId = input<string | null>(null);
  readonly roomId = input<string | null>(null);
  /** Set by a thread's composer: only that thread's messages are listed. */
  readonly threadId = input<string | null>(null);
  /**
   * The last message went after Send now or Cancel, and the focused button with it: the host
   * gives focus to the composer.
   */
  readonly listGone = output<void>();
  /** The room's list and a thread's can be open side by side, with the same message in both. */
  protected readonly idPrefix = `scheduled-${nextList++}-`;

  private readonly key = computed<ConversationKey | null>(() => {
    const accountId = this.accountId();
    const roomId = this.roomId();
    return accountId && roomId ? { accountId, roomId } : null;
  });
  protected readonly messages = computed(() => {
    const key = this.key();
    const threadId = this.threadId();
    const inRoom = key ? this.scheduled.scheduledIn(key) : [];
    return threadId
      ? inRoom.filter((message) => message.threadId === threadId)
      : inRoom;
  });
  protected readonly listOpen = signal(false);
  private readonly toggle = viewChild<ElementRef<HTMLButtonElement>>('toggle');
  /** Every reason to read the list; a newer one, or another room, drops the read under way. */
  private readonly reads = new Subject<ConversationKey>();
  /** The message found overdue last, and how long that read was waited for. */
  private overdue: { delayId: string; waitMs: number } | null = null;
  /** The message a send-now or cancel is running for. */
  protected readonly busy = signal<string | null>(null);

  constructor() {
    this.reads
      .pipe(
        switchMap((key) =>
          defer(() => this.scheduled.refresh(key)).pipe(
            // A list left stale by a failed read would never show that its message was sent.
            map((read) => {
              if (!read) throw new Error('scheduled messages not read');
            }),
            retry({
              count: RETRIES,
              delay: (_, attempt) => timer(RETRY_MS * 2 ** (attempt - 1)),
            }),
            catchError(() => EMPTY),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe();
    effect(() => {
      const key = this.key();
      if (key) this.refresh(key);
    });
    // The homeserver sends a message without telling this client, so the list is read again
    // when the next one is due.
    effect((onCleanup) => {
      const key = this.key();
      const [next] = this.messages();
      if (!key || !next) return;
      const timer = setTimeout(
        () => this.refresh(key),
        Math.min(this.untilSent(next), MAX_TIMEOUT_MS),
      );
      onCleanup(() => clearTimeout(timer));
    });
  }

  /**
   * How long until `message` is likely sent. `sendAt` is the homeserver's time: by a clock that
   * runs ahead of it, a message is overdue for as long as the two differ.
   */
  private untilSent(message: ScheduledMessage): number {
    const { delayId, sendAt } = message;
    const dueIn = sendAt - Date.now();
    if (dueIn > 0) return dueIn + OVERDUE_MS;
    const waitMs =
      this.overdue?.delayId === delayId
        ? Math.min(this.overdue.waitMs * 2, MAX_OVERDUE_MS)
        : OVERDUE_MS;
    this.overdue = { delayId, waitMs };
    return waitMs;
  }

  protected sendNow(message: ScheduledMessage): void {
    this.manage(message, (key) => this.scheduled.sendNow(key, message.delayId));
  }

  protected cancel(message: ScheduledMessage): void {
    this.manage(message, (key) => this.scheduled.cancel(key, message.delayId));
  }

  protected edit(message: ScheduledMessage): void {
    const key = this.key();
    if (!key) return;
    this.scheduled
      .maxDelayMs(key.accountId)
      .pipe(
        switchMap((maxDelayMs) =>
          this.scheduleDialog.schedule$(
            key,
            message.source ?? message.body,
            [],
            // An unread limit is left to the homeserver, which refuses what it will not hold.
            maxDelayMs || Number.POSITIVE_INFINITY,
            message,
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((saved) => {
        // However it closed: a save the dialog did not see through may still have happened.
        this.refresh(key);
        // The saved message is a new row, so the Edit button focus would return to is gone.
        if (saved) this.toggle()?.nativeElement.focus();
      });
  }

  protected refreshOpenRoom(): void {
    const key = this.key();
    if (key && document.visibilityState === 'visible') this.refresh(key);
  }

  private manage(
    message: ScheduledMessage,
    action: (key: ConversationKey) => Observable<boolean>,
  ): void {
    const key = this.key();
    if (!key || this.busy()) return;
    this.busy.set(message.delayId);
    const hadFocus = this.host.contains(document.activeElement);
    action(key)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((done) => {
        this.busy.set(null);
        if (!done) {
          this.toast.show(this.translate('composer.scheduled.actionFailed'), {
            variant: 'danger',
          });
        }
        if (hadFocus) {
          afterNextRender(() => this.restoreFocus(), {
            injector: this.injector,
          });
        }
      });
  }

  /** The pressed button left with its row: without this the next Tab starts at the page's top. */
  private restoreFocus(): void {
    if (document.activeElement !== document.body) return;
    const toggle = this.toggle();
    if (toggle) toggle.nativeElement.focus();
    else this.listGone.emit();
  }

  private refresh(key: ConversationKey): void {
    this.reads.next(key);
  }
}
