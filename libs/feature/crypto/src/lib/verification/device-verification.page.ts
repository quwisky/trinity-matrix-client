import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  untracked,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { cryptoText } from '../crypto-text';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { EMPTY, Observable, switchMap } from 'rxjs';
import {
  MANAGE_IDENTITY,
  TrustDevicesService,
  TrustService,
  TrustUsersService,
  TrustVerificationService,
  type TrustDialogResult,
  type VerifyBlock,
  visibleId,
} from '@trinity/data-access/trust';
import { resolveInternalReturnTo, runWithBusy } from '@trinity/util/ui';
import {
  PageHeaderComponent,
  TrnCardImports,
} from '@trinity/components/navigation-layout';
import { TrnButton } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import { QrScannerComponent } from '@trinity/components/controls';
import { DateTimeFormatService, QrCodeService } from '@trinity/platform-native';
import { SasCompareComponent } from './sas-compare.component';
import { displayText, errorText } from '@trinity/util/matrix';

/**
 * Drives an interactive device verification (emoji SAS) against
 * {@link TrustVerificationService}, rendering every stage. Used as a routed page
 * (`/encryption/verify`) and as modal content, opened by the application presenter or by
 * the verification host; `asModal` flips the close/finish behaviour.
 */
@Component({
  selector: 'trn-device-verification',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './device-verification.page.html',
  styleUrl: './device-verification.page.scss',
  providers: [provideTranslocoScope('crypto')],
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    TrnCardImports,
    NgTemplateOutlet,
    PageHeaderComponent,
    TrnButton,
    TrnDialogShellComponent,
    SasCompareComponent,
    QrScannerComponent,
    TrnSpinnerComponent,
  ],
})
export class DeviceVerificationPage {
  private readonly verification = inject(TrustVerificationService);
  private readonly trust = inject(TrustService);
  private readonly users = inject(TrustUsersService);
  private readonly devices = inject(TrustDevicesService);
  private readonly qrCode = inject(QrCodeService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  // Present only when opened as a dialog (by the presenter or the verification host);
  // null on the routed page.
  private readonly dialogRef = inject<TrnDialogRef<TrustDialogResult>>(
    TrnDialogRef,
    { optional: true },
  );
  private readonly destroyRef = inject(DestroyRef);
  private readonly text = cryptoText();

  /**
   * Stands in for the value a sentence names: the template splits the translated sentence
   * on it and renders the value between the halves with its own markup.
   */
  protected readonly slot = '\uE000';

  readonly active = this.verification.active;
  /** The other user's ID as text, so no character in it can pass for another person's. */
  protected readonly otherUser = computed(() =>
    visibleId(this.active()?.otherUserId ?? ''),
  );
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  /** The unverified sessions to pick from, once there turned out to be several. */
  protected readonly sessions = signal<
    readonly { id: string; shownId: string | null; name: string | null }[]
  >([]);
  private readonly scannerRequestId = signal<number | null>(null);
  private readonly stageHeading =
    viewChild<ElementRef<HTMLHeadingElement>>('stageHeading');
  // Declining, the default answer to a request for access, takes the first focus.
  private readonly initialFocus = viewChild('initialFocus', {
    read: ElementRef<HTMLElement>,
  });
  private lastFocusedView = '';
  readonly scanning = () => {
    const active = this.active();
    return (
      active?.stage === 'ready' && this.scannerRequestId() === active.requestId
    );
  };
  readonly cameraSupported = this.qrCode.cameraSupported;
  readonly fmt = inject(DateTimeFormatService);
  readonly qrCodeUrl = signal<string | null>(null);
  private qrRequest = 0;

  /**
   * An identity set up elsewhere without recovery can only be verified from a device that
   * holds it. Before this device sends a request, while its own request is unanswered, or
   * once it has stopped, point someone without that device to Security settings, where the
   * confirmed reset lives; this dialog never offers the reset itself. A modal offers it
   * only when its opener said closing can land there.
   */
  readonly offerSecuritySettings = computed(() => {
    if (
      this.trust.status() !== 'needs-verification' ||
      (this.asModal() && !this.canOpenSecuritySettings())
    ) {
      return false;
    }
    const active = this.active();
    return (
      !active ||
      (active.isSelfVerification &&
        !active.incoming &&
        (active.stage === 'requested' || active.stage === 'cancelled'))
    );
  });

  /**
   * This device is known not to hold its user-signing key, so it cannot sign another
   * user's identity. Not derived from `status`, which is wrong about it in both directions.
   */
  readonly cannotSignUsers = computed(
    () => this.trust.canSignUsers() === false,
  );

  /** What this device needs first: the member card's text and flow, so the two agree. */
  readonly verifyBlock = this.trust.verifyBlock;

  /**
   * Matching emoji with another user finishes the flow even when this device holds no
   * user-signing key and so signed nothing. Only their trust status says they are verified,
   * and it can arrive a moment after `done`.
   */
  readonly otherUserVerified = computed(() => {
    const active = this.active();
    return (
      active?.stage === 'done' &&
      !active.isSelfVerification &&
      !!active.otherUserId &&
      untracked(() => this.users.userTrust(active.otherUserId as string))() ===
        'verified'
    );
  });

  /** What a finished verification achieved, never judged by its stage alone. */
  protected readonly doneHeading = computed(() => {
    const active = this.active();
    if (!active?.isSelfVerification) {
      return this.otherUserVerified()
        ? 'crypto.verify.done.userVerified'
        : 'crypto.verify.done.emojiMatched';
    }
    if (active.ownDevicesVerified === null) {
      return 'crypto.verify.done.checking';
    }
    return active.ownDevicesVerified
      ? 'crypto.verify.done.deviceVerified'
      : 'crypto.verify.done.notVerified';
  });

  private readonly synchronizeQrUi = effect(() => {
    if (this.active()?.stage !== 'qr-shown') {
      this.clearQr();
    }

    const target = this.initialFocus() ?? this.stageHeading();
    const view = this.focusView();
    if (!target || view === this.lastFocusedView) {
      return;
    }
    this.lastFocusedView = view;
    queueMicrotask(() => {
      if (this.focusView() === view) {
        (this.initialFocus() ?? this.stageHeading())?.nativeElement.focus({
          preventScroll: true,
        });
      }
    });
  });

  readonly asModal = input(false);
  /**
   * Set by the application presenter when closing this modal with `MANAGE_IDENTITY` lands
   * in Security settings: it opens Settings there, or Security is already beneath. Not set
   * over another Settings section, where the button's label would not be true.
   */
  readonly canOpenSecuritySettings = input(false);
  /** The device to verify; the routed page reads it from the `device` query parameter. */
  readonly deviceId = input<string | null>(null);
  readonly closed = output<void>();

  private readonly chosenDevice = computed(
    () => this.deviceId() ?? this.route.snapshot.queryParamMap.get('device'),
  );

  constructor() {
    this.verification.trackPage(this.destroyRef);
  }

  /** A verified device asks an unverified session; any other asks whoever can verify it. */
  start(): void {
    this.run(
      this.devices.list().pipe(
        switchMap((devices) => {
          // Not `trust.thisDeviceVerified()`, which is unknown just after a page load.
          if (!devices.find((device) => device.isCurrent)?.isVerified) {
            return this.verification.startSelfVerification();
          }
          const unverified = devices.filter((device) => !device.isVerified);
          const chosen = unverified.find(
            ({ id }) => id === this.chosenDevice(),
          );
          if (chosen) {
            return this.verification.startSelfVerification(chosen.id);
          }
          if (unverified.length > 1) {
            this.sessions.set(
              unverified.map(({ id, displayName }) => ({
                id,
                shownId: displayText(id),
                name: displayName === id ? null : displayText(displayName),
              })),
            );
            return EMPTY;
          }
          return this.verification.startSelfVerification(unverified[0]?.id);
        }),
      ),
    );
  }
  verifySession(deviceId: string): void {
    this.run(this.verification.startSelfVerification(deviceId));
  }
  accept(): void {
    this.run(this.verification.accept());
  }
  startSas(): void {
    this.scannerRequestId.set(null);
    this.clearQr();
    this.run(this.verification.startSas());
  }
  showQr(): void {
    runWithBusy(this.verification.showQr(), {
      busy: this.busy,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.text),
    }).subscribe((data) => {
      const request = ++this.qrRequest;
      this.qrCode
        .createDataUrl(data)
        .then((url) => {
          if (request === this.qrRequest) {
            this.qrCodeUrl.set(url);
          }
        })
        .catch(() => {
          if (request === this.qrRequest) {
            this.error.set(this.text('crypto.verify.qr.renderFailed'));
          }
        });
    });
  }
  hideQr(): void {
    this.clearQr();
    this.verification.hideQr();
  }
  startQrScan(): void {
    this.error.set(null);
    this.scannerRequestId.set(this.active()?.requestId ?? null);
  }
  cancelQrScan(): void {
    this.scannerRequestId.set(null);
  }
  scanQr(data: Uint8ClampedArray): void {
    this.scannerRequestId.set(null);
    this.clearQr();
    this.run(this.verification.scanQr(data));
  }
  confirmQr(): void {
    this.run(this.verification.confirmQr());
  }
  confirm(): void {
    this.run(this.verification.confirmSas());
  }
  reportMismatch(): void {
    this.run(this.verification.mismatchSas());
  }
  cancel(): void {
    this.run(this.verification.cancel());
  }

  private focusView(): string {
    const active = this.active();
    const taker = this.initialFocus() ? 'answer' : 'heading';
    const stage = active?.stage ?? (this.sessions().length ? 'pick' : 'idle');
    return `${active?.requestId ?? 'idle'}:${stage}:${this.scanning()}:${taker}`;
  }

  /** Drop the sensitive code and any render still in flight. */
  private clearQr(): void {
    this.qrRequest++;
    this.qrCodeUrl.set(null);
  }

  finish(): void {
    this.verification.dismiss();
    this.leave();
  }

  cancelAndLeave(): void {
    this.cancelInFlight();
    this.leave();
  }

  /**
   * Decline another user's request and open the flow that brings this device its keys.
   * Routed, since Trust cannot ask Workspace for a dialog; it returns to where the
   * request was answered.
   */
  declineAndOpen(flow: NonNullable<VerifyBlock['action']>['flow']): void {
    const returnTo = this.asModal()
      ? this.router.url
      : this.route.snapshot.queryParamMap.get('returnTo');
    // Named, so the page refuses once another Account is on screen.
    const account = this.trust.activeAccountId();
    this.cancelAndLeaveModal();
    void this.router.navigate([`/encryption/${flow}`], {
      queryParams: {
        ...(returnTo ? { returnTo } : {}),
        ...(account ? { account } : {}),
      },
    });
  }

  /**
   * Drop the unanswered request and go to Security settings: navigate on the routed page,
   * or close the modal asking its opener to present Settings there.
   */
  openSecuritySettings(): void {
    // The other device may have answered since the button was last rendered.
    if (!this.offerSecuritySettings()) {
      return;
    }
    if (this.asModal()) {
      // Close with the result before dismissing, so the result is set however the dialog's
      // host reacts to `active()` clearing.
      this.closed.emit();
      this.dialogRef?.close(MANAGE_IDENTITY);
      this.cancelInFlight();
      return;
    }
    this.cancelInFlight();
    void this.router.navigateByUrl('/settings/security', { replaceUrl: true });
  }

  private cancelAndLeaveModal(): void {
    this.cancelInFlight();
    if (this.asModal()) {
      this.closed.emit();
      this.dialogRef?.close();
    }
  }

  private cancelInFlight(): void {
    const stage = this.active()?.stage;
    if (stage && stage !== 'done' && stage !== 'cancelled') {
      // The flow is closing either way; an unsent cancel leaves the request to time out.
      this.verification.cancel().subscribe({ error: () => undefined });
    }
    this.verification.dismiss();
  }

  private leave(): void {
    if (this.asModal()) {
      // @Outputs aren't bound on dialog-created components, so close the dialog ourselves;
      // `closed` is still emitted for any @Output-bound host. VerificationHostComponent
      // also closes the incoming-request dialog once `active()` clears; CDK's close() is
      // idempotent, so either path tears it down once.
      this.closed.emit();
      this.dialogRef?.close();
      return;
    }
    // Return to where the flow was launched from; off-app targets are rejected by
    // resolveInternalReturnTo.
    const returnTo = this.route.snapshot.queryParamMap.get('returnTo');
    void this.router.navigateByUrl(resolveInternalReturnTo(returnTo), {
      replaceUrl: true,
    });
  }

  private run(action: Observable<void>): void {
    runWithBusy(action, {
      busy: this.busy,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.text),
    }).subscribe();
  }
}
