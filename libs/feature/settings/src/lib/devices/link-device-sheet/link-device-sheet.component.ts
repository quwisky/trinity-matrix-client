import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  QrSignInService,
  type QrDeviceLinker,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustDevicesService, TrustService } from '@trinity/data-access/trust';
import { errorText } from '@trinity/util/matrix';
import { settingsTranslator } from '../../shared/settings-translator';
import { LinkDeviceComponent } from '../link-device/link-device.component';
import { LinkDeviceKeysComponent } from '../link-device-keys/link-device-keys.component';

/**
 * Settings › Devices: links a new device as the account that was active when it opened. Without
 * all the keys a new device needs, it asks for the recovery key first. It closes with an error
 * for the page to show, or with null; closing cancels a link in progress.
 */
@Component({
  selector: 'trn-link-device-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './link-device-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    LinkDeviceComponent,
    LinkDeviceKeysComponent,
    TranslocoDirective,
    TrnButton,
    TrnDialogShellComponent,
    TrnSpinnerComponent,
  ],
})
export class LinkDeviceSheetComponent {
  private readonly sheet = inject<TrnDialogRef<string | null>>(TrnDialogRef);
  private readonly devices = inject(TrustDevicesService);
  private readonly qrSignIn = inject(QrSignInService);
  private readonly trustStatus = inject(TrustService).status;
  private readonly activeAccountId = inject(MatrixClientService).activeUserId;
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly accountId = this.activeAccountId();
  private readonly keysStep = viewChild(LinkDeviceKeysComponent);
  private readonly linkStep = viewChild(LinkDeviceComponent);
  private readonly checkingHeading =
    viewChild<ElementRef<HTMLElement>>('checkingHeading');

  protected readonly linker = signal<QrDeviceLinker | null>(
    this.devices.canShareSecrets()
      ? this.qrSignIn.linkerForActiveAccount()
      : null,
  );
  /** The recovery key was accepted; checking whether this device holds all the keys now. */
  protected readonly checkingKeys = signal(false);
  /**
   * The account may have secret storage, so a recovery key can fetch the keys. Only the
   * statuses that mean "no secret storage" say no; an unknown status still asks for the key.
   */
  protected readonly hasRecovery = computed(() => {
    const status = this.trustStatus();
    return status !== 'needs-setup' && status !== 'needs-verification';
  });

  /** False while only the step's own Cancel may end the flow. */
  readonly canDismiss = computed(() => {
    const step = this.linkStep() ?? this.keysStep();
    return !this.checkingKeys() && (step?.canDismiss() ?? true);
  });

  constructor() {
    // A link never outlives its account or this device's ability to share the keys.
    effect(() => {
      const keysLost = this.linker() && !this.devices.canShareSecrets();
      if (this.accountId !== this.activeAccountId() || keysLost) {
        this.close();
      }
    });
    effect(() => this.checkingHeading()?.nativeElement.focus());
  }

  /** The recovery key fetched the keys; open the scanner once this device can share them. */
  protected keysUnlocked(): void {
    this.checkingKeys.set(true);
    this.devices
      .refreshCanShareSecrets()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (canShare) => this.startLink(canShare),
        error: (error: unknown) =>
          this.sheet.close(errorText(error, this.translate())),
      });
  }

  protected close(): void {
    this.sheet.close(null);
  }

  private startLink(canShare: boolean): void {
    if (this.accountId !== this.activeAccountId()) {
      this.close();
      return;
    }
    if (!canShare || !this.devices.canShareSecrets()) {
      this.sheet.close(this.translate()('settings.devices.missingKeys'));
      return;
    }
    this.linker.set(this.qrSignIn.linkerForActiveAccount());
    this.checkingKeys.set(false);
  }
}
