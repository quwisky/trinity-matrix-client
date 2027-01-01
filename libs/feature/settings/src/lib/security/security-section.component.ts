import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrustService } from '@trinity/data-access/trust';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { catchError, from, of } from 'rxjs';
import {
  SecureStorageService,
  StoragePersistenceService,
  TrackFileChooserDirective,
} from '@trinity/platform-native';
import { AppLockGroupComponent } from './app-lock-group/app-lock-group.component';
import { EncryptionStatusGroupComponent } from './encryption-status-group/encryption-status-group.component';
import { MessageKeys } from './message-keys';

/**
 * Security settings sub-page: this account's end-to-end-encryption posture (secure backup
 * set up, session cross-signing verified, key backup on), launching the existing recovery and
 * verify flows to fix each. It owns no crypto logic: it reads {@link TrustService} status
 * signals and delegates presentation to the Workspace application surface.
 */
@Component({
  selector: 'trn-security-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security-section.component.html',
  providers: [provideTranslocoScope('settings'), MessageKeys],
  imports: [
    TranslocoDirective,
    AppLockGroupComponent,
    EncryptionStatusGroupComponent,
    TrackFileChooserDirective,
    TrnSettingsGroupComponent,
    TrnButton,
  ],
})
export class SecuritySectionComponent {
  private readonly crypto = inject(TrustService);
  private readonly matrix = inject(MatrixClientService);
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly destroyRef = inject(DestroyRef);
  private readonly secure = inject(SecureStorageService);
  private readonly storagePersistence = inject(StoragePersistenceService);
  private destroyed = false;

  /** True when this section is mounted inside the web/Electron settings modal. */
  readonly inSettingsDialog = input(false);

  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('keyFile');

  /** Saves and loads the message key file. */
  readonly keys = inject(MessageKeys);

  /** Where this device stands on encryption setup (drives the encryption card). */
  readonly health = this.crypto.health;
  readonly status = this.crypto.status;
  /** Verified here, but only the device holding the identity can set up recovery. */
  readonly setupElsewhere = this.crypto.recoverySetupElsewhere;
  /** Whether a server-side key backup is active for this session. */
  readonly keyBackupActive = this.crypto.keyBackupActive;
  /** Whether this session is cross-signing verified. */
  readonly sessionVerified = this.crypto.thisDeviceVerified;
  /** False when this device's keys sit in a store created before stores were encrypted. */
  readonly cryptoStoreEncrypted = this.matrix.cryptoStoreEncrypted;
  /** The system may clear local data under storage pressure and can't be asked not to (iOS). */
  readonly localDataEvictable = !this.storagePersistence.offered();
  readonly spaceLow = toSignal(from(this.storagePersistence.spaceLow()), {
    initialValue: false,
  });
  /** Secrets sit unprotected on disk because this host's keychain could not be used. */
  readonly withoutKeychain = toSignal(
    from(this.secure.storesUnprotectedSecrets()).pipe(
      catchError(() => of(false)),
    ),
    { initialValue: false },
  );

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
  }

  /** First-device setup: generate a recovery key + bootstrap cross-signing/backup. */
  setUp(): void {
    this.openTrustSurface('setup');
  }

  /** Trust this device from the account's saved recovery key. */
  unlock(): void {
    this.openTrustSurface('unlock');
  }

  /**
   * The escape hatch for someone with no key. Same screen as {@link unlock} (one
   * implementation of an irreversible flow), but it arrives with the reset offered.
   */
  resetRecovery(): void {
    this.openTrustSurface('unlock', true);
  }

  /** Verify this session against another signed-in one (emoji SAS). */
  verifySession(): void {
    this.openTrustSurface('verify');
  }

  private openTrustSurface(
    flow: 'setup' | 'unlock' | 'verify',
    offerReset = false,
  ): void {
    const nested = this.inSettingsDialog();
    // Read at the press: the flow is presented later, and must not act for another Account.
    const accountId = this.crypto.activeAccountId();
    this.applicationSurfaces
      .open({
        surface: { kind: 'trust', flow },
        context: {
          returnTo: { kind: 'settings', section: 'security' },
          ...(accountId ? { accountId } : {}),
          ...(nested
            ? {
                placement: 'nested' as const,
                ownerActive: () => !this.destroyed,
              }
            : {}),
          ...(offerReset ? { offerReset: true } : {}),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Open the file picker to import keys from a previously-exported file. */
  pickKeyFile(): void {
    this.keys.choosingFile();
    this.fileInput()?.nativeElement.click();
  }

  onKeyFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    if (file) {
      this.keys.load(file);
    }
  }
}
