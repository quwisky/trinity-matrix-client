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
import {
  FormField,
  FormRoot,
  disabled,
  form,
  hidden,
  max,
  min,
  required,
  validate,
} from '@angular/forms/signals';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoService,
} from '@jsverse/transloco';
import {
  TrnButton,
  TrnInput,
  TrnLabel,
  TrnRadioGroupComponent,
  type TrnRadioOption,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  BannerComponent,
  TrnProgressComponent,
} from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  ConversationExportService,
  EXPORT_MESSAGE_LIMIT,
  exportAsHtml,
  exportAsJson,
  exportAsText,
  exportFileName,
  type ExportFormat,
  type ExportRange,
  type ExportStep,
} from '@trinity/data-access/timeline';
import { HostFileExportService } from '@trinity/runtime/host';
import { isoDateOf, localDayStartFromIso } from '@trinity/util/matrix';
import {
  filter,
  finalize,
  map,
  of,
  switchMap,
  tap,
  type Observable,
} from 'rxjs';
import { roomsTranslator } from '../shared/rooms-translator';

/** What a finished export wrote. */
export interface ExportConversationResult {
  readonly messages: number;
  /** The room held more than one export takes; the newest were written. */
  readonly truncated: boolean;
}

type ExportDone = Extract<ExportStep, { kind: 'done' }>;

/**
 * Writes a room's messages to a plain-text, web page or JSON file. Closes with what was written once
 * the file is saved, or `undefined` when cancelled; closing while it reads stops the read.
 */
@Component({
  selector: 'trn-export-conversation',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    TrnButton,
    TrnInput,
    TrnLabel,
    TrnRadioGroupComponent,
    TrnIconComponent,
    BannerComponent,
    TrnProgressComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
  templateUrl: './export-conversation.component.html',
})
export class ExportConversationComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<ExportConversationResult | undefined>>(TrnDialogRef);
  private readonly exporter = inject(ConversationExportService);
  private readonly files = inject(HostFileExportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly transloco = inject(TranslocoService);
  private readonly translate = roomsTranslator();
  private readonly model = signal({
    range: 'all' as ExportRange['kind'],
    since: isoDateOf(Date.now()),
    count: 100,
    format: 'text' as ExportFormat,
  });

  /** Null while the chosen range is not one an export can start from. */
  private readonly range = computed((): ExportRange | null => {
    const { range, since, count } = this.model();
    if (range === 'all') return { kind: 'all' };
    if (range === 'last') return { kind: 'last', count };
    const ts = localDayStartFromIso(since);
    return ts === null ? null : { kind: 'since', ts };
  });

  /** Messages read so far; null while no export runs. */
  protected readonly read = signal<number | null>(null);
  /** Messages still waiting for a key once every page is read; null before that. */
  protected readonly decrypting = signal<number | null>(null);
  /** How much of a web page is written, in percent; null while none is being written. */
  protected readonly writing = signal<number | null>(null);
  protected readonly failed = signal(false);
  protected readonly limit = EXPORT_MESSAGE_LIMIT;
  protected readonly today = isoDateOf(Date.now());

  protected readonly exportForm = form(this.model, (path) => {
    disabled(path, { when: () => this.read() !== null });
    hidden(path.since, {
      when: ({ valueOf }) => valueOf(path.range) !== 'since',
    });
    required(path.since);
    hidden(path.count, {
      when: ({ valueOf }) => valueOf(path.range) !== 'last',
    });
    required(path.count);
    min(path.count, 1);
    max(path.count, EXPORT_MESSAGE_LIMIT);
    validate(path.count, ({ value }) =>
      Number.isInteger(value()) ? null : { kind: 'integer' },
    );
  });

  protected readonly rangeOptions = computed(() => {
    const t = this.translate();
    return [
      { value: 'all', label: t('rooms.exportConversation.rangeAll') },
      { value: 'since', label: t('rooms.exportConversation.rangeSince') },
      { value: 'last', label: t('rooms.exportConversation.rangeLast') },
    ].map((option): TrnRadioOption<ExportRange['kind']> => ({
      ...option,
      value: option.value as ExportRange['kind'],
      testId: `export-range-${option.value}`,
    }));
  });

  protected readonly formatOptions = computed(() => {
    const t = this.translate();
    return [
      {
        value: 'text',
        label: t('rooms.exportConversation.formatText'),
        description: t('rooms.exportConversation.formatTextHint'),
        testId: 'export-format-text',
      },
      {
        value: 'html',
        label: t('rooms.exportConversation.formatHtml'),
        description: t('rooms.exportConversation.formatHtmlHint'),
        testId: 'export-format-html',
      },
      {
        value: 'json',
        label: t('rooms.exportConversation.formatJson'),
        description: t('rooms.exportConversation.formatJsonHint'),
        testId: 'export-format-json',
      },
    ] satisfies TrnRadioOption<ExportFormat>[];
  });

  protected readonly canExport = computed(
    () => this.exportForm().valid() && this.range() !== null,
  );

  /** Only a fixed number of messages has an end to measure against. */
  protected readonly percent = computed(() => {
    const writing = this.writing();
    if (writing !== null) return writing;
    const range = this.range();
    const read = this.read();
    return range?.kind === 'last' && read !== null && this.decrypting() === null
      ? Math.min(100, Math.round((read / range.count) * 100))
      : null;
  });

  readonly accountId = input.required<string>();
  readonly roomId = input.required<string>();
  readonly roomName = input.required<string>();
  readonly encrypted = input.required<boolean>();

  protected start(): void {
    const range = this.range();
    if (!this.canExport() || !range || this.read() !== null) return;
    const format = this.model().format;
    this.failed.set(false);
    this.read.set(0);
    this.exporter
      .export({ accountId: this.accountId(), roomId: this.roomId() }, range)
      .pipe(
        tap((step) => {
          if (step.kind === 'progress') this.read.set(step.messages);
          if (step.kind === 'decrypting') this.decrypting.set(step.pending);
        }),
        filter((step): step is ExportDone => step.kind === 'done'),
        switchMap((done) =>
          this.fileOf(done, format, range).pipe(
            switchMap((bytes) =>
              this.files.save({
                bytes,
                filename: exportFileName(this.roomName(), format, Date.now()),
              }),
            ),
            map((outcome) => ({ outcome, done })),
          ),
        ),
        finalize(() => {
          this.read.set(null);
          this.decrypting.set(null);
          this.writing.set(null);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ({ outcome, done }) => {
          if (outcome.kind === 'completed') {
            this.dialogRef.close({
              messages: done.messages.length,
              truncated: done.truncated,
            });
          } else if (outcome.kind !== 'cancelled') {
            this.failed.set(true);
          }
        },
        error: () => this.failed.set(true),
      });
  }

  protected cancel(): void {
    this.dialogRef.close(undefined);
  }

  private fileOf(
    done: ExportDone,
    format: ExportFormat,
    range: ExportRange,
  ): Observable<Blob> {
    const room = {
      id: this.roomId(),
      name: this.roomName(),
      encrypted: this.encrypted(),
    };
    if (format === 'json') {
      return of(
        new Blob([exportAsJson(room, done.messages, Date.now())], {
          type: 'application/json',
        }),
      );
    }
    const t = this.translate();
    const labels = {
      redacted: t('rooms.exportConversation.labelRedacted'),
      deletedEvent: t('rooms.exportConversation.labelDeletedEvent'),
      undecryptable: t('rooms.exportConversation.labelUndecryptable'),
      edited: t('rooms.exportConversation.labelEdited'),
      warning: (reasonKey: string) => t(reasonKey),
    };
    if (format === 'html') {
      return exportAsHtml(
        room,
        done.messages,
        {
          ...labels,
          lang: this.transloco.getActiveLang(),
          range:
            range.kind === 'all'
              ? t('rooms.exportConversation.rangeAll')
              : range.kind === 'last'
                ? t('rooms.exportConversation.htmlRangeLast', {
                    count: range.count,
                  })
                : t('rooms.exportConversation.htmlRangeSince', {
                    date: isoDateOf(range.ts),
                  }),
          exported: t('rooms.exportConversation.htmlExported'),
          timesUtc: t('rooms.exportConversation.htmlTimesUtc'),
          replyTo: t('rooms.exportConversation.htmlReplyTo'),
          replyMissing: t('rooms.exportConversation.htmlReplyMissing'),
          attachment: t('rooms.exportConversation.htmlAttachment'),
          spoiler: t('rooms.exportConversation.htmlSpoiler'),
          image: t('rooms.exportConversation.htmlImage'),
        },
        Date.now(),
        (written) =>
          this.writing.set(Math.round((written / done.messages.length) * 100)),
      ).pipe(
        map((html) => new Blob([html], { type: 'text/html;charset=utf-8' })),
      );
    }
    return of(
      new Blob([exportAsText(done.messages, labels)], {
        type: 'text/plain;charset=utf-8',
      }),
    );
  }
}
