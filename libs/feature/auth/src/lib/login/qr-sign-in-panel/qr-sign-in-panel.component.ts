import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
  type OnInit,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, FormRoot, form, pattern } from '@angular/forms/signals';
import { TranslocoDirective, TranslocoPipe } from '@jsverse/transloco';
import type { Subscription } from 'rxjs';
import {
  QrSignInService,
  type NewDeviceState,
  type QrSignInFailure,
} from '@trinity/data-access/auth';
import { DateTimeFormatService, QrCodeService } from '@trinity/platform-native';
import {
  TrnButton,
  TrnFieldImports,
  TrnInput,
} from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import { authTranslator, type AuthMessage } from '../../auth-message';

/** Failures a new code cannot fix; "Sign in another way" is their next action. */
const FINAL_FAILURES: ReadonlySet<QrSignInFailure> = new Set([
  'unsupported',
  'already-signed-in',
  'other-server',
]);

const FAILURE_KEYS = {
  expired: 'auth.qr.failure.expired',
  declined: 'auth.qr.failure.declined',
  insecure: 'auth.qr.failure.insecure',
  unsupported: 'auth.qr.failure.unsupported',
  // Here it is this device that already holds the account.
  'already-signed-in': 'auth.qr.failure.alreadySignedIn',
  'other-server': 'auth.qr.failure.otherServer',
  network: 'auth.qr.failure.network',
  unknown: 'auth.qr.failure.unknown',
} as const satisfies Record<QrSignInFailure, string>;

/** The new device's side of a QR sign-in: shows the code, then follows the other device. */
@Component({
  selector: 'trn-qr-sign-in-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: 'qr-sign-in-panel.component.html',
  styleUrl: 'qr-sign-in-panel.component.scss',
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    FormField,
    FormRoot,
    TrnButton,
    TrnFieldImports,
    TrnInput,
    TrnSpinnerComponent,
  ],
  host: { '(keydown.escape)': 'onEscape($event)' },
})
export class QrSignInPanelComponent implements OnInit {
  private readonly qrSignIn = inject(QrSignInService);
  private readonly qrCode = inject(QrCodeService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly dateTime = inject(DateTimeFormatService);
  private readonly injector = inject(Injector);
  private readonly translate = authTranslator();
  /** What each step moves focus to: its heading, or the field it asks to fill. */
  private readonly stepFocus = viewChild<ElementRef<HTMLElement>>('stepFocus');
  private flow: Subscription | null = null;
  /** Counts flows, so a QR code rendered for an abandoned flow is dropped. */
  private attempt = 0;

  readonly homeserverUrl = input.required<string>();
  /** The server entered; the other device must be signed in on it. */
  readonly serverName = input.required<string>();
  readonly signedIn = output<{ verified: boolean }>();
  readonly back = output<void>();

  readonly state = signal<NewDeviceState>({ kind: 'creating' });
  readonly qrUrl = signal<string | null>(null);
  readonly step = computed(() => this.state().kind);
  private readonly checkModel = signal({ number: '' });
  readonly checkForm = form(this.checkModel, (path) => {
    pattern(path.number, /^\d{2}$/);
  });
  private readonly checkSubmitted = signal(false);
  /** The other device scanned this code; a later expiry is about time, not about scanning. */
  private readonly codeScanned = signal(false);
  readonly canSubmitCheckCode = computed(
    () =>
      !this.checkSubmitted() &&
      this.checkModel().number !== '' &&
      this.checkForm().valid(),
  );
  /** What the live region says; written after each render, never on insertion. */
  readonly announcement = signal('');
  readonly finalFailures = FINAL_FAILURES;

  constructor() {
    effect(() => {
      this.step();
      afterNextRender(() => this.stepFocus()?.nativeElement.focus(), {
        injector: this.injector,
      });
    });
    effect(() => {
      const text = this.translate()(this.announcementFor(this.state()));
      afterNextRender(() => this.announcement.set(text), {
        injector: this.injector,
      });
    });
  }

  ngOnInit(): void {
    this.start();
  }

  /** Start a new flow, which shows a new code; the previous one is cancelled. */
  start(): void {
    this.flow?.unsubscribe();
    this.attempt++;
    this.state.set({ kind: 'creating' });
    this.qrUrl.set(null);
    this.checkModel.set({ number: '' });
    this.checkSubmitted.set(false);
    this.codeScanned.set(false);
    this.flow = this.qrSignIn
      .signInByShowingCode(this.homeserverUrl(), this.serverName())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (state) => this.apply(state),
        error: () => this.state.set({ kind: 'failed', reason: 'unknown' }),
      });
  }

  protected failureKey(reason: QrSignInFailure) {
    return reason === 'expired' && this.codeScanned()
      ? 'auth.qr.failure.expiredAfterScan'
      : FAILURE_KEYS[reason];
  }

  submitCheckCode(enter: (typed: string) => void): void {
    if (!this.canSubmitCheckCode()) return;
    this.checkSubmitted.set(true);
    enter(this.checkModel().number);
  }

  /** Escape belongs to this panel, so nothing around it acts on it too. */
  onEscape(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.leave();
  }

  /** Cancel the sign-in and return to the other ways to sign in. */
  leave(): void {
    this.flow?.unsubscribe();
    this.back.emit();
  }

  private announcementFor(state: NewDeviceState): AuthMessage {
    switch (state.kind) {
      case 'creating':
        return { key: 'auth.qr.creating' };
      case 'showing-code':
        return { key: 'auth.qr.ready' };
      case 'enter-check-code':
        return { key: 'auth.qr.checkAnnouncement' };
      case 'waiting-for-approval':
        return { key: 'auth.qr.approveAnnouncement' };
      case 'signing-in':
        return { key: 'auth.qr.signingIn' };
      case 'done':
        return { key: 'auth.qr.signedIn' };
      case 'failed':
        // The failure's own alert speaks for it.
        return { text: '' };
    }
  }

  private apply(state: NewDeviceState): void {
    this.state.set(state);
    if (state.kind === 'showing-code') {
      const attempt = this.attempt;
      this.qrCode
        .createDataUrl(new Uint8ClampedArray(state.qr))
        .then((url) => {
          if (attempt === this.attempt) this.qrUrl.set(url);
        })
        .catch(() => {
          if (attempt === this.attempt) {
            this.flow?.unsubscribe();
            this.state.set({ kind: 'failed', reason: 'unknown' });
          }
        });
    } else if (state.kind === 'enter-check-code') {
      this.codeScanned.set(true);
    } else if (state.kind === 'done') {
      this.signedIn.emit({ verified: state.verified });
    }
  }
}
