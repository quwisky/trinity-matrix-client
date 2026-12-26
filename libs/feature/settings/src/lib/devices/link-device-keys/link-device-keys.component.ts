import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { FormField, disabled, form } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrustOperationError, TrustService } from '@trinity/data-access/trust';
import { catchError, of, throwError } from 'rxjs';
import {
  TrnButton,
  TrnFieldImports,
  TrnInput,
} from '@trinity/components/controls';
import {
  TrnFieldLockComponent,
  TrnSpinnerComponent,
} from '@trinity/components/generic-content';
import { runWithBusy } from '@trinity/util/ui';
import { settingsTranslator } from '../../shared/settings-translator';
import { errorText } from '@trinity/util/matrix';

/**
 * This device is already verified here, so the unlock screen's advice to verify it is wrong.
 * True both when recovery lacks the keys and when the account has no recovery at all.
 */
const NO_KEYS_IN_RECOVERY = 'settings.devices.keys.noKeysInRecovery';

/**
 * Before linking: this device is verified but lacks a private cross-signing key a new device
 * needs, typically the master key, which emoji verification does not hand over. The recovery
 * key fetches all three from secret storage; without one, it says where to link from.
 */
@Component({
  selector: 'trn-link-device-keys',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './link-device-keys.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    TrnButton,
    TrnFieldImports,
    TrnInput,
    TrnFieldLockComponent,
    TrnSpinnerComponent,
  ],
  host: { class: 'block py-3', '(keydown.escape)': 'cancel()' },
})
export class LinkDeviceKeysComponent {
  private readonly trust = inject(TrustService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly heading =
    viewChild.required<ElementRef<HTMLElement>>('heading');
  private readonly translate = settingsTranslator();
  private readonly keyModel = signal({ recoveryKey: '' });

  /** The account has a recovery key that can unlock its secret storage. */
  readonly hasRecovery = input.required<boolean>();
  /** The keys are on this device now; the owner opens the scanner. */
  readonly unlocked = output<void>();
  readonly cancelled = output<void>();

  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly keyForm = form(this.keyModel, (path) => {
    disabled(path.recoveryKey, {
      when: () => this.busy() && this.translate()('settings.devices.keys.wait'),
    });
  });
  readonly hasKey = computed(
    () => this.keyModel().recoveryKey.trim().length > 0,
  );

  constructor() {
    afterNextRender(() => this.heading().nativeElement.focus());
  }

  /** Escape matches the Cancel button, which a recovery in flight disables. */
  cancel(): void {
    if (!this.busy()) {
      this.cancelled.emit();
    }
  }

  submit(): void {
    const key = this.keyModel().recoveryKey.trim();
    if (!key || this.busy()) {
      return;
    }
    runWithBusy(
      this.trust.recoverWithKey(key).pipe(
        // Linking needs only the signing keys, which are here; no try brings the backup key.
        catchError((error: unknown) =>
          error instanceof TrustOperationError &&
          error.messageKey === 'trust.backupKeyUnusable'
            ? of(undefined)
            : throwError(() => error),
        ),
      ),
      { busy: this.busy, error: this.error, destroyRef: this.destroyRef },
      {
        formatError: (error) =>
          error instanceof TrustOperationError &&
          error.kind === 'recovery-not-configured'
            ? this.translate()(NO_KEYS_IN_RECOVERY)
            : errorText(error, this.translate()),
      },
    ).subscribe(() => {
      this.keyModel.set({ recoveryKey: '' });
      this.unlocked.emit();
    });
  }
}
