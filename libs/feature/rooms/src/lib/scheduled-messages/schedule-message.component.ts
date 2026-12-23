import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, FormRoot, form, validate } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ConversationKey,
} from '@trinity/data-access/timeline';
import { type Mention } from '@trinity/util/matrix';
import { injectRoomsTranslate } from '../shared/rooms-translator';

type TimeFailure = 'invalid' | 'past' | 'tooFar';

/** `ts` as a `datetime-local` value: local time, to the minute. */
export function localDateTimeOf(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Pick when a message is sent, then hand it to the homeserver. Closes with `true` once the
 * homeserver holds it. A native `datetime-local` input, as the jump-to-date dialog uses a
 * native date input.
 */
@Component({
  selector: 'trn-schedule-message',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnInput,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
  templateUrl: './schedule-message.component.html',
})
export class ScheduleMessageComponent {
  private readonly dialogRef = inject<TrnDialogRef<boolean>>(TrnDialogRef);
  private readonly scheduled = inject(ScheduledMessages);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();

  readonly conversation = input.required<ConversationKey>();
  readonly text = input.required<string>();
  readonly mentions = input<readonly Mention[]>([]);
  /** The homeserver's longest delay in ms; Infinity when it names none. */
  readonly maxDelayMs = input.required<number>();

  private readonly model = signal({
    at: localDateTimeOf(Date.now() + 60 * 60_000),
  });
  readonly timeForm = form(this.model, (path) => {
    validate(path.at, ({ value }) => {
      const failure = this.failureOf(value());
      return failure
        ? { kind: failure, message: this.failureText(failure) }
        : undefined;
    });
  });

  protected readonly earliest = localDateTimeOf(Date.now());
  protected readonly latest = computed(() =>
    Number.isFinite(this.maxDelayMs())
      ? localDateTimeOf(Date.now() + this.maxDelayMs())
      : null,
  );
  protected readonly encrypted = computed(() =>
    this.scheduled.isEncrypted(this.conversation()),
  );
  protected readonly sending = signal(false);
  /** What the homeserver refused, until the time is changed. */
  private readonly refused = signal<{ at: string; text: string } | null>(null);
  protected readonly error = computed(() => {
    const refused = this.refused();
    return (
      this.timeForm.at().errors()[0]?.message ??
      (refused?.at === this.model().at ? refused.text : null)
    );
  });

  schedule(): void {
    const at = this.model().at;
    if (this.sending()) return;
    // The form checked the time when it was typed, and it may have passed since.
    const failure = this.failureOf(at);
    if (failure) {
      this.refused.set({ at, text: this.failureText(failure) });
      return;
    }
    this.sending.set(true);
    this.scheduled
      .schedule(
        this.conversation(),
        this.text(),
        this.mentions(),
        new Date(at).getTime(),
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        this.sending.set(false);
        if (outcome.kind === 'scheduled') {
          this.dialogRef.close(true);
          return;
        }
        this.refused.set({
          at,
          text: this.failureText(
            outcome.reason === 'too-far' ? 'tooFar' : 'failed',
          ),
        });
      });
  }

  cancel(): void {
    this.dialogRef.close(false);
  }

  private failureOf(at: string): TimeFailure | null {
    const delay = new Date(at).getTime() - Date.now();
    if (Number.isNaN(delay)) return 'invalid';
    if (delay <= 0) return 'past';
    return delay > this.maxDelayMs() ? 'tooFar' : null;
  }

  private failureText(failure: TimeFailure | 'failed'): string {
    return this.translate(`composer.scheduled.${failure}`);
  }
}
