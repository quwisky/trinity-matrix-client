import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  maxLength,
  schema,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import { TrnButton, TrnLabel, TrnTextarea } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { finalize } from 'rxjs';
import {
  BUG_REPORT_CONFIG,
  BugReportFactsService,
  DateTimeFormatService,
  ExternalBrowserService,
  buildBugReportUrl,
} from '@trinity/platform-native';
import {
  settingsTranslator,
  type SettingsTranslate,
} from '../../shared/settings-translator';

/** The description's ceiling; GitHub gets the rest typed into the issue itself. */
export const REPORT_DESCRIPTION_MAX_LENGTH = 2000;

interface ReportModel {
  description: string;
}

const reportSchema = (
  dateTime: DateTimeFormatService,
  text: Signal<SettingsTranslate>,
) =>
  schema<ReportModel>((path) => {
    maxLength(path.description, REPORT_DESCRIPTION_MAX_LENGTH, {
      message: () =>
        text()('settings.advanced.report.dialog.tooLong', {
          max: dateTime.formatNumber(REPORT_DESCRIPTION_MAX_LENGTH),
        }),
    });
  });

/**
 * Report a bug: describe the problem and open a GitHub issue pre-filled with it and the app,
 * platform and homeserver facts. The description only pre-fills the issue and is never stored.
 */
@Component({
  selector: 'trn-report-bug-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './report-bug-dialog.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    FormField,
    FormRoot,
    TrnButton,
    TrnLabel,
    TrnTextarea,
    TrnDialogActions,
    TrnDialogShellComponent,
  ],
})
export class ReportBugDialogComponent {
  private readonly browser = inject(ExternalBrowserService);
  private readonly config = inject(BUG_REPORT_CONFIG);
  private readonly dialogRef = inject<TrnDialogRef<void>>(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly model = signal<ReportModel>({ description: '' });
  /** Undefined until the homeservers answer or the probe budget runs out. */
  private readonly facts = toSignal(inject(BugReportFactsService).facts());

  readonly reportForm = form(
    this.model,
    reportSchema(this.dateTime, settingsTranslator()),
  );
  readonly canOpenGitHub = computed(
    () => this.facts() !== undefined && !this.reportForm().invalid(),
  );
  readonly descriptionError = computed(
    () => this.reportForm.description().errors()[0]?.message ?? null,
  );
  /** The hint, plus the error while there is one, so a screen reader hears why. */
  readonly descriptionDescribedBy = computed(() =>
    [
      'report-bug-description-hint',
      'report-bug-public-note',
      this.descriptionError() ? 'report-bug-description-error' : null,
    ]
      .filter((id) => id !== null)
      .join(' '),
  );
  readonly openFailed = signal(false);
  readonly opening = signal(false);

  openGitHub(): void {
    const repository = this.config.issueRepositoryUrl;
    const facts = this.facts();
    if (!repository || !facts || this.opening() || !this.canOpenGitHub()) {
      return;
    }
    const url = buildBugReportUrl(repository, {
      description: this.model().description,
      facts,
    });
    if (!url) {
      this.openFailed.set(true);
      return;
    }
    this.openFailed.set(false);
    this.opening.set(true);
    this.browser
      .open(url)
      .pipe(
        finalize(() => this.opening.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (opened) => this.openFailed.set(!opened),
        error: () => this.openFailed.set(true),
      });
  }

  close(): void {
    this.dialogRef.close();
  }
}
