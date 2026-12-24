import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
  type OnInit,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  readonly,
  validate,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput, TrnTextarea } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ConversationKey,
  type ScheduleContext,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { parseSlashAction, type Mention } from '@trinity/util/matrix';
import { injectRoomsTranslate } from '../shared/rooms-translator';

type TimeFailure = 'invalid' | 'past' | 'tooFar';
type Preset = 'inAnHour' | 'tomorrowMorning' | 'mondayMorning';
/** The string that says why the homeserver refused. */
const REFUSALS = {
  'too-far': 'tooFar',
  failed: 'failed',
  due: 'due',
} as const;
/** The hour "morning" means in a preset. */
const MORNING_HOUR = 9;

/** `ts` as a `datetime-local` value: local time, to the minute. */
export function localDateTimeOf(ts: number): string {
  const date = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The times the dialog offers at `now`, soonest first. On a Sunday, Monday is tomorrow. */
export function presetTimes(
  now: number,
): readonly { preset: Preset; at: number }[] {
  const morningIn = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return date.setHours(MORNING_HOUR, 0, 0, 0);
  };
  const daysToMonday = (8 - new Date(now).getDay()) % 7 || 7;
  return [
    { preset: 'inAnHour', at: now + 60 * 60_000 },
    { preset: 'tomorrowMorning', at: morningIn(1) },
    ...(daysToMonday > 1
      ? [{ preset: 'mondayMorning' as const, at: morningIn(daysToMonday) }]
      : []),
  ];
}

/**
 * Pick when a message is sent, then hand it to the homeserver. Closes with `true` once the
 * homeserver holds it. A native `datetime-local` input, as the jump-to-date dialog uses a
 * native date input.
 *
 * With `editing` it changes a scheduled message instead: its text can be rewritten too, and
 * the dialog stays open with that text until the homeserver holds the new version.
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
    TrnTextarea,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
  templateUrl: './schedule-message.component.html',
})
export class ScheduleMessageComponent implements OnInit {
  private readonly dialogRef = inject<TrnDialogRef<boolean>>(TrnDialogRef);
  private readonly scheduled = inject(ScheduledMessages);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();

  readonly conversation = input.required<ConversationKey>();
  readonly text = input.required<string>();
  readonly mentions = input<readonly Mention[]>([]);
  /** The homeserver's longest delay in ms; Infinity when it names none. */
  readonly maxDelayMs = input.required<number>();
  /** The scheduled message this dialog changes; `text` is its source, or its body if none. */
  readonly editing = input<ScheduledMessage | null>(null);
  /** The thread a new message goes into and the message it replies to. */
  readonly context = input<ScheduleContext>({});

  private readonly model = signal({
    text: '',
    at: localDateTimeOf(Date.now() + 60 * 60_000),
  });
  readonly scheduleForm = form(this.model, (path) => {
    validate(path.text, ({ value }) => {
      const text = value().trim();
      if (!text) {
        return {
          kind: 'required',
          message: this.translate('composer.scheduled.empty'),
        };
      }
      // Nothing here runs it, and the homeserver would send it as typed.
      return parseSlashAction(text)
        ? {
            kind: 'action',
            message: this.translate('composer.scheduled.action'),
          }
        : undefined;
    });
    readonly(path.text, { when: () => this.textLocked() });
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
  protected readonly presets = computed(() =>
    presetTimes(Date.now())
      .filter(({ at }) => at - Date.now() <= this.maxDelayMs())
      .map(({ preset }) => preset),
  );
  /** No composer text builds this message again, so an edit would change more than its text. */
  protected readonly textLocked = computed(
    () => this.editing()?.source === null || this.targetChanged(),
  );
  /** A save found that the message this reply answers no longer reads as its quote does. */
  private readonly targetChanged = signal(false);
  /** Why the text is locked; a reply's quote is one more thing an edit can lose. */
  protected readonly lockReason = computed(() =>
    this.editing()?.replyTo ? 'replyLocked' : 'textLocked',
  );
  protected readonly encrypted = computed(() =>
    this.scheduled.isEncrypted(this.conversation()),
  );
  /** A save is under way: the dialog stays until its outcome can be shown. */
  readonly sending = signal(false);
  /** What the homeserver refused, until the time is changed. */
  private readonly refused = signal<{ at: string; text: string } | null>(null);
  protected readonly error = computed(() => {
    const refused = this.refused();
    return (
      this.scheduleForm.text().errors()[0]?.message ??
      this.scheduleForm.at().errors()[0]?.message ??
      (refused?.at === this.model().at ? refused.text : null)
    );
  });

  ngOnInit(): void {
    const editing = this.editing();
    this.model.set({
      text: this.text(),
      at: editing ? localDateTimeOf(editing.sendAt) : this.model().at,
    });
  }

  /** The time is worked out now, not when the dialog opened. */
  protected pick(preset: Preset): void {
    const at = presetTimes(Date.now()).find((time) => time.preset === preset);
    if (at) {
      this.model.update((model) => ({ ...model, at: localDateTimeOf(at.at) }));
    }
  }

  schedule(): void {
    const { at, text } = this.model();
    if (this.sending() || this.scheduleForm().invalid()) return;
    // The form checked the time when it was typed, and it may have passed since.
    const failure = this.failureOf(at);
    if (failure) {
      this.refused.set({ at, text: this.failureText(failure) });
      return;
    }
    this.sending.set(true);
    const editing = this.editing();
    const sendAt = this.sendAtOf(at);
    (editing
      ? this.scheduled.replace(
          this.conversation(),
          editing,
          text.trim(),
          sendAt,
        )
      : this.scheduled.schedule(
          this.conversation(),
          text.trim(),
          this.mentions(),
          sendAt,
          this.context(),
        )
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        this.sending.set(false);
        if (outcome.kind === 'scheduled') {
          // The changed message is held either way; what became of the old one is said.
          if (outcome.old) {
            this.toast.show(
              this.translate(
                outcome.old === 'gone'
                  ? 'composer.scheduled.oldGone'
                  : 'composer.scheduled.bothScheduled',
              ),
              // Kept until closed: nothing else says a second message may go out.
              {
                variant: outcome.old === 'gone' ? 'warning' : 'danger',
                duration: 0,
              },
            );
          }
          this.dialogRef.close(true);
          return;
        }
        if (outcome.reason === 'target') {
          // Trying again cannot work. The text goes back to what is held and locks, which
          // says why, so that Save changes the time alone.
          this.targetChanged.set(true);
          this.model.update((model) => ({ ...model, text: this.text() }));
          return;
        }
        this.refused.set({
          at,
          text: this.failureText(REFUSALS[outcome.reason]),
        });
      });
  }

  cancel(): void {
    if (this.sending()) return;
    this.dialogRef.close(false);
  }

  private failureOf(at: string): TimeFailure | null {
    const delay = this.sendAtOf(at) - Date.now();
    if (Number.isNaN(delay)) return 'invalid';
    if (delay <= 0) return 'past';
    return delay > this.maxDelayMs() ? 'tooFar' : null;
  }

  /** The field holds minutes: an edit that leaves it alone keeps the message's exact time. */
  private sendAtOf(at: string): number {
    const editing = this.editing();
    return editing && at === localDateTimeOf(editing.sendAt)
      ? editing.sendAt
      : new Date(at).getTime();
  }

  private failureText(
    failure: TimeFailure | (typeof REFUSALS)[keyof typeof REFUSALS],
  ): string {
    return this.translate(`composer.scheduled.${failure}`);
  }
}
