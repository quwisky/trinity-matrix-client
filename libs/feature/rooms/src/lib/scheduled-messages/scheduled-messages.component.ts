import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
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
import { type Observable, of, switchMap, timer } from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/** How long after a failed read of the list it is read once more. */
const RETRY_MS = 5000;
/** The longest `setTimeout` takes before it fires at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** The account's scheduled messages in the open room, above its composer. */
@Component({
  selector: 'trn-scheduled-messages',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [TranslocoDirective, BannerComponent, TrnButton, TrnIconComponent],
  templateUrl: './scheduled-messages.component.html',
})
export class ScheduledMessagesComponent {
  private readonly scheduled = inject(ScheduledMessages);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();
  protected readonly fmt = inject(DateTimeFormatService);

  readonly accountId = input<string | null>(null);
  readonly roomId = input<string | null>(null);

  private readonly key = computed<ConversationKey | null>(() => {
    const accountId = this.accountId();
    const roomId = this.roomId();
    return accountId && roomId ? { accountId, roomId } : null;
  });
  protected readonly messages = computed(() => {
    const key = this.key();
    return key ? this.scheduled.scheduledIn(key) : [];
  });
  protected readonly listOpen = signal(false);
  /** The message a send-now or cancel is running for. */
  protected readonly busy = signal<string | null>(null);

  constructor() {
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
        Math.min(Math.max(next.sendAt - Date.now(), 0) + 1000, MAX_TIMEOUT_MS),
      );
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected sendNow(message: ScheduledMessage): void {
    this.manage(message, (key) => this.scheduled.sendNow(key, message.delayId));
  }

  protected cancel(message: ScheduledMessage): void {
    this.manage(message, (key) => this.scheduled.cancel(key, message.delayId));
  }

  private manage(
    message: ScheduledMessage,
    action: (key: ConversationKey) => Observable<boolean>,
  ): void {
    const key = this.key();
    if (!key || this.busy()) return;
    this.busy.set(message.delayId);
    action(key)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((done) => {
        this.busy.set(null);
        if (!done) {
          this.toast.show(this.translate('composer.scheduled.actionFailed'), {
            variant: 'danger',
          });
        }
      });
  }

  private refresh(key: ConversationKey): void {
    this.scheduled
      .refresh(key)
      .pipe(
        // A list left stale by a failed read would never show that its message was sent.
        switchMap((read) =>
          read
            ? of(read)
            : timer(RETRY_MS).pipe(
                switchMap(() => this.scheduled.refresh(key)),
              ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }
}
