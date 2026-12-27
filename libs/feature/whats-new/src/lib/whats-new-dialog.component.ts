import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  BUG_REPORT_CONFIG,
  DateTimeFormatService,
  ExternalBrowserService,
} from '@trinity/platform-native';
import type { ReleaseNote } from '@trinity/data-access/whats-new';

/** The notes of the releases a device has not seen yet, newest first, shown after an update. */
@Component({
  selector: 'trn-whats-new-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './whats-new-dialog.component.html',
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
})
export class WhatsNewDialogComponent {
  private readonly browser = inject(ExternalBrowserService);
  private readonly dialogRef = inject<TrnDialogRef<void>>(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly toast = inject(TrnToastService);
  private readonly transloco = inject(TranslocoService);

  readonly repositoryUrl = inject(BUG_REPORT_CONFIG).issueRepositoryUrl;
  readonly releases = input.required<readonly ReleaseNote[]>();
  /** Each is also its key under `whatsNew.sections`. */
  readonly sections = ['added', 'fixed', 'changed', 'reverted'] as const;

  /** A bare date parses as local midnight, so pin it to UTC; the formatter reads it in UTC. */
  releaseDate(date: string): string {
    return this.dateTime.formatDate(Date.parse(`${date}T00:00:00Z`), 'medium');
  }

  openReleasePage(): void {
    this.browser
      .open(`${this.repositoryUrl}/releases/tag/v${this.releases()[0].version}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (!opened) {
          this.toast.show(this.transloco.translate('whatsNew.openFailed'), {
            duration: 4000,
            variant: 'danger',
          });
        }
      });
  }

  close(): void {
    this.dialogRef.close();
  }
}
