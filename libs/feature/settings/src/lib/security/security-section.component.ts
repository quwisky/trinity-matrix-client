import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrustService } from '@trinity/data-access/trust';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { HostFileExportService } from '@trinity/runtime/host';
import {
  type MonoTypeOperatorFunction,
  type Observable,
  catchError,
  filter,
  finalize,
  from,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  SecureStorageService,
  StoragePersistenceService,
  TrackFileChooserDirective,
} from '@trinity/platform-native';
import { settingsTranslator } from '../shared/settings-translator';
import { AppLockGroupComponent } from './app-lock-group/app-lock-group.component';
import { EncryptionStatusGroupComponent } from './encryption-status-group/encryption-status-group.component';
import { errorText } from '@trinity/util/matrix';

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
  providers: [provideTranslocoScope('settings')],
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
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly files = inject(HostFileExportService);
  private readonly secure = inject(SecureStorageService);
  private readonly storagePersistence = inject(StoragePersistenceService);
  private readonly accountId = this.matrix.activeUserId;
  private readonly accountId$ = toObservable(this.accountId);
  private readonly translate = settingsTranslator();
  private destroyed = false;
  /** The Account shown when the key file chooser was opened. */
  private keyFileAccount: string | null = null;

  /** True when this section is mounted inside the web/Electron settings modal. */
  readonly inSettingsDialog = input(false);

  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('keyFile');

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

  /** True while an export/import is in flight (disables the buttons). */
  readonly busy = signal(false);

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

  /** Export this device's room keys to a passphrase-encrypted file. */
  exportKeys(): void {
    const account = this.accountId();
    if (!account) {
      return;
    }
    const text = this.translate();
    const pin = this.pinTo(account, text('settings.security.exportSwitched'));
    // The file is named for its Account; ":" is not allowed in a file name everywhere.
    const owner = account.replace(/^@/, '').replace(/[^\w.-]/g, '_');
    this.alert
      .prompt$({
        header: text('settings.security.exportKeys'),
        message: text('settings.security.exportPassphraseMessage'),
        placeholder: text('settings.security.passphrase'),
        inputLabel: text('settings.security.passphrase'),
        inputType: 'password',
        confirmText: text('settings.security.export'),
        cancelText: text('settings.security.cancel'),
        closeWhen: pin.switched,
      })
      .pipe(
        pin.whileShown(),
        filter((passphrase): passphrase is string => Boolean(passphrase)),
        // The input is masked and a mistyped passphrase makes a file nobody can open.
        switchMap((passphrase) =>
          this.alert
            .prompt$({
              header: text('settings.security.exportKeys'),
              message: text('settings.security.exportRepeatMessage'),
              placeholder: text('settings.security.repeatPassphrase'),
              inputLabel: text('settings.security.repeatPassphrase'),
              inputType: 'password',
              required: true,
              confirmText: text('settings.security.export'),
              cancelText: text('settings.security.cancel'),
              closeWhen: pin.switched,
            })
            .pipe(
              pin.whileShown(),
              filter((repeated): repeated is string => Boolean(repeated)),
              filter((repeated) => {
                const matches = repeated === passphrase;
                if (!matches) {
                  this.toast.show(
                    text('settings.security.passphraseMismatch'),
                    { duration: 4000, variant: 'danger' },
                  );
                }
                return matches;
              }),
            ),
        ),
        tap(() => this.busy.set(true)),
        switchMap((passphrase) => this.crypto.exportRoomKeys(passphrase)),
        pin.whileShown(),
        switchMap((armored) =>
          this.files.save({
            bytes: new Blob([armored], { type: 'text/plain' }),
            filename: `trinity-room-keys-${owner}.txt`,
          }),
        ),
        finalize(() => this.busy.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'cancelled') return;
          this.toast.show(
            outcome.kind === 'completed'
              ? text('settings.security.exported', { account })
              : text('settings.security.exportFailed', { account }),
            {
              duration: outcome.kind === 'completed' ? 3000 : 4000,
              variant: outcome.kind === 'completed' ? 'success' : 'danger',
            },
          );
        },
        error: () => {
          this.toast.show(text('settings.security.exportFailed', { account }), {
            duration: 4000,
            variant: 'danger',
          });
        },
      });
  }

  /** Open the file picker to import keys from a previously-exported file. */
  pickKeyFile(): void {
    this.keyFileAccount = this.accountId();
    this.fileInput()?.nativeElement.click();
  }

  /** Read the picked export file, prompt for its passphrase, and import the keys. */
  onKeyFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    // The file was chosen for the Account shown when its chooser opened.
    const account = this.keyFileAccount ?? this.accountId();
    this.keyFileAccount = null;
    if (!file || !account) {
      return;
    }
    const text = this.translate();
    const pin = this.pinTo(account, text('settings.security.importSwitched'));
    of(null)
      .pipe(
        pin.whileShown(),
        switchMap(() =>
          this.alert.prompt$({
            header: text('settings.security.importKeys'),
            message: text('settings.security.importPassphraseMessage'),
            placeholder: text('settings.security.passphrase'),
            inputType: 'password',
            confirmText: text('settings.security.import'),
            cancelText: text('settings.security.cancel'),
            closeWhen: pin.switched,
          }),
        ),
        pin.whileShown(),
        filter((passphrase): passphrase is string => Boolean(passphrase)),
        switchMap((passphrase) =>
          from(file.text()).pipe(map((armored) => ({ armored, passphrase }))),
        ),
        pin.whileShown(),
        tap(() => this.busy.set(true)),
        switchMap(({ armored, passphrase }) =>
          this.crypto.importRoomKeys(armored, passphrase),
        ),
        finalize(() => this.busy.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.toast.show(text('settings.security.imported', { account }), {
            duration: 3000,
            variant: 'success',
          });
        },
        error: (err: unknown) => {
          // Named, since the answer can arrive after another Account became the shown one.
          this.toast.show(
            err instanceof Error
              ? text('settings.security.importFailed', {
                  account,
                  error: errorText(err, text),
                })
              : text('settings.security.importUnreadable', { account }),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  /**
   * Ties a key action to the Account it was started for. The dialog and its prompts outlive
   * an Account switch, and the keys go to or come from whichever Account is active when the
   * action runs: `whileShown` stops the action with `refusal` once that is another Account.
   */
  private pinTo(
    account: string,
    refusal: string,
  ): {
    switched: Observable<unknown>;
    whileShown: <T>() => MonoTypeOperatorFunction<T>;
  } {
    return {
      switched: this.accountId$.pipe(filter((id) => id !== account)),
      whileShown: () =>
        filter(() => {
          const shown = this.accountId() === account;
          if (!shown) {
            this.toast.show(refusal, { duration: 4000, variant: 'danger' });
          }
          return shown;
        }),
    };
  }
}
