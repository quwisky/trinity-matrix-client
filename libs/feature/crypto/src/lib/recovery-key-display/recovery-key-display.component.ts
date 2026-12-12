import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { DOCUMENT } from '@angular/common';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { cryptoText } from '../crypto-text';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { HostFileExportService } from '@trinity/runtime/host';

/** How long the "Copied" affordance stays visible after a successful copy. */
const COPIED_FEEDBACK_MS = 2000;

/**
 * Presents an encoded recovery key: a selectable monospace block with copy and download
 * actions. Purely presentational (the parent owns the "shown once" gate). File export is
 * hidden only when the selected host explicitly reports it unavailable.
 */
@Component({
  selector: 'trn-recovery-key-display',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['recovery-key-display.component.scss'],
  providers: [provideTranslocoScope('crypto')],
  imports: [TranslocoDirective, TrnButton, TrnIconComponent],
  templateUrl: './recovery-key-display.component.html',
})
export class RecoveryKeyDisplayComponent {
  private readonly document = inject(DOCUMENT);
  private readonly files = inject(HostFileExportService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly text = cryptoText();

  readonly recoveryKey = input.required<string>();

  readonly copied = signal(false);

  readonly copyFailed = signal(false);

  readonly announcement = signal('');

  private readonly fileSupport = toSignal(this.files.support(), {
    initialValue: { kind: 'unavailable', reason: 'not-implemented' } as const,
  });

  /** Every host decides support through the operation contract, never an identity branch. */
  readonly canDownload = computed(
    () => this.fileSupport().kind === 'supported',
  );

  copy(): void {
    const clipboard = this.document.defaultView?.navigator.clipboard;
    if (!clipboard) {
      // No Clipboard API (insecure context / older WebView): prompt manual copy.
      this.failCopy();
      return;
    }
    void clipboard.writeText(this.recoveryKey()).then(
      () => {
        this.copyFailed.set(false);
        this.copied.set(true);
        this.announcement.set(
          this.text('crypto.recoveryKey.copiedAnnouncement'),
        );
        setTimeout(() => this.copied.set(false), COPIED_FEEDBACK_MS);
      },
      () => this.failCopy(),
    );
  }

  download(): void {
    const blob = new Blob([this.recoveryKey()], { type: 'text/plain' });
    this.files
      .save({ bytes: blob, filename: 'trinity-recovery-key.txt' })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          // A dismissed share sheet may have saved nothing: never announce "downloaded"
          // for it, and clear an earlier message so it doesn't linger.
          if (outcome.kind === 'cancelled') {
            this.announcement.set('');
            return;
          }
          this.announcement.set(
            this.text(
              outcome.kind === 'completed'
                ? 'crypto.recoveryKey.downloadedAnnouncement'
                : 'crypto.recoveryKey.downloadFailedAnnouncement',
            ),
          );
        },
        error: () =>
          this.announcement.set(
            this.text('crypto.recoveryKey.downloadFailedAnnouncement'),
          ),
      });
  }

  private failCopy(): void {
    this.copied.set(false);
    this.copyFailed.set(true);
    this.announcement.set(
      this.text('crypto.recoveryKey.copyFailedAnnouncement'),
    );
  }
}
