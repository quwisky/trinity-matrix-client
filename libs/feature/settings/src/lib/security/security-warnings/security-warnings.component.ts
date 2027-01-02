import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnInsetGroup } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  SecureStorageService,
  StoragePersistenceService,
} from '@trinity/platform-native';
import { catchError, from, of } from 'rxjs';
import type { KeyBackupHelp } from '../security-status';

/** What puts this device's keys or messages at risk, one card each. */
@Component({
  selector: 'trn-security-warnings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security-warnings.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    TrnIconComponent,
    TrnInsetGroup,
  ],
  host: { class: 'block' },
})
export class SecurityWarningsComponent {
  private readonly storagePersistence = inject(StoragePersistenceService);
  /** The system may clear local data under storage pressure and can't be asked not to (iOS). */
  private readonly localDataEvictable = !this.storagePersistence.offered();

  /** Whether key backup is on; null while unknown. */
  readonly backupActive = input.required<boolean | null>();
  readonly backupHelp = input.required<KeyBackupHelp | null>();

  protected readonly spaceLow = toSignal(
    from(this.storagePersistence.spaceLow()),
    { initialValue: false },
  );
  /** Secrets sit unprotected on disk because this host's keychain could not be used. */
  protected readonly withoutKeychain = toSignal(
    from(inject(SecureStorageService).storesUnprotectedSecrets()).pipe(
      catchError(() => of(false)),
    ),
    { initialValue: false },
  );
  /** False when this device's keys sit in a store created before stores were encrypted. */
  protected readonly cryptoStoreEncrypted =
    inject(MatrixClientService).cryptoStoreEncrypted;
  protected readonly localDataAtRisk = computed(
    () => this.localDataEvictable && this.backupActive() !== true,
  );
}
