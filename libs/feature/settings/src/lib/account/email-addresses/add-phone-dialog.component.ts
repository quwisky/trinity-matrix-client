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
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  pattern,
  required,
} from '@angular/forms/signals';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoService,
} from '@jsverse/transloco';
import {
  TrnButton,
  TrnInput,
  TrnLabel,
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  ContactAddressesWorkflow,
  type ContactAddressAddResult,
  type ContactAddressRefusal,
  type ContactAddressRefused,
  type PendingPhone,
  type PhoneCodeCheck,
  type PhoneCodeResult,
} from '@trinity/data-access/contact-addresses';
import { of, switchMap } from 'rxjs';
import { serverNameOf } from '../delete-account/delete-account.copy';
import { ReauthBrowserStepComponent } from '../reauth/reauth-browser-step.component';
import { ReauthPasswordStepComponent } from '../reauth/reauth-password-step.component';
import { ReauthPrompts, type ReauthStep } from '../reauth/reauth-prompts';
import { settingsTranslator } from '../../shared/settings-translator';
import { CALLING_CODES } from './calling-codes';
import { phoneRefusalMessage } from './email-addresses.copy';
import { VerifyCodeStepComponent } from './verify-code-step.component';

/** What the add dialog closes with once the number is bound. */
export interface AddPhoneClosed {
  readonly kind: 'added';
  /** The number in international format, for the confirmation. */
  readonly number: string;
}

/** Where the add dialog is; each step is one screen of the same dialog. */
export type AddPhoneStep =
  | { readonly kind: 'number' }
  | { readonly kind: 'code'; readonly pending: PendingPhone }
  | ReauthStep
  | { readonly kind: 'working' }
  | {
      readonly kind: 'stopped';
      readonly reason: ContactAddressRefusal;
      readonly retryAfterMs?: number;
    };

type CodeStep = Extract<AddPhoneStep, { kind: 'code' }>;

/** Digits with the separators people type; the server decides whether the number exists. */
const PHONE_NUMBER = /^\+?[\d\s().-]{4,24}$/;

/** The country of the browser's language, when the list has it. */
function defaultCountry(): string {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    return region && Object.hasOwn(CALLING_CODES, region) ? region : 'US';
  } catch {
    return 'US';
  }
}

/** Settings › Account › Add phone number: text a code, then confirm it. */
@Component({
  selector: 'trn-add-phone-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './add-phone-dialog.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    FormField,
    FormRoot,
    ReauthBrowserStepComponent,
    ReauthPasswordStepComponent,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnInput,
    TrnLabel,
    TrnSelectComponent,
    VerifyCodeStepComponent,
  ],
})
export class AddPhoneDialogComponent {
  private readonly workflow = inject(ContactAddressesWorkflow);
  private readonly transloco = inject(TranslocoService);
  private readonly ref = inject(TrnDialogRef, { optional: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  /** The code step to return to when re-authentication is backed out of. */
  private sent: CodeStep | null = null;
  /** The server took the code for `sent`, so a retry goes straight to adding. */
  private codeAccepted = false;
  private readonly waitTimers: ReturnType<typeof setTimeout>[] = [];
  private readonly prompts = new ReauthPrompts((step) => this.step.set(step));
  private readonly translate = settingsTranslator();

  /** The account the number is added to, fixed when the dialog opened. */
  readonly accountId = input.required<string>();

  readonly step = signal<AddPhoneStep>({ kind: 'number' });
  protected readonly busy = signal(false);
  protected readonly numberError = signal('');
  protected readonly resent = signal(false);
  /** Why the last Resend or Continue failed, shown on the code step. */
  protected readonly codeError = signal('');
  protected readonly resendWaitMs = signal(0);
  protected readonly continueWaitMs = signal(0);

  private readonly model = signal({ country: defaultCountry(), number: '' });
  protected readonly numberForm = form(this.model, (path) => {
    required(path.country);
    required(path.number);
    pattern(path.number, PHONE_NUMBER);
  });

  protected readonly countries = computed<TrnSelectOption<string>[]>(() => {
    // Read so the names follow a language change.
    this.translate();
    const lang = this.transloco.getActiveLang();
    const names = new Intl.DisplayNames([lang], { type: 'region' });
    return Object.entries(CALLING_CODES)
      .map(([code, calling]) => ({
        value: code,
        label: `${names.of(code) ?? code} (+${calling})`,
        testId: `add-phone-country-${code}`,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, lang));
  });
  protected readonly server = computed(() => serverNameOf(this.accountId()));
  protected readonly title = computed(() => {
    const text = this.translate();
    switch (this.step().kind) {
      case 'code':
        return text('settings.account.phones.codeTitle');
      case 'password':
        return text('settings.account.reauth.passwordTitle');
      case 'browser':
        return text('settings.account.reauth.browserTitle');
      case 'stopped':
        return text('settings.account.phones.stoppedTitle');
      case 'working':
        return text('settings.account.phones.workingTitle');
      default:
        return text('settings.account.phones.numberTitle');
    }
  });
  protected readonly sentNumber = computed(() => {
    const step = this.step();
    return step.kind === 'code' ? step.pending.formatted : '';
  });
  protected readonly stoppedMessage = computed(() => {
    const step = this.step();
    return step.kind === 'stopped' ? this.message(step) : '';
  });
  protected readonly passwordRejected = computed(() => {
    const step = this.step();
    return step.kind === 'password' && step.rejected;
  });
  protected readonly browserUrl = computed(() => {
    const step = this.step();
    return step.kind === 'browser' ? step.url : '';
  });
  protected readonly browserPending = computed(() => {
    const step = this.step();
    return step.kind === 'browser' && step.pending;
  });

  constructor() {
    let first = true;
    effect(() => {
      const step = this.step();
      if (first) {
        first = false;
        return;
      }
      untracked(() => this.focusStep(step));
    });
    this.destroyRef.onDestroy(() => {
      this.waitTimers.forEach(clearTimeout);
      this.prompts.dispose();
    });
  }

  /** Escape and the close control are ignored once the request cannot be called back. */
  canDismiss(): boolean {
    return this.step().kind !== 'working';
  }

  close(): void {
    if (this.canDismiss()) this.ref?.close();
  }

  submitNumber(): void {
    if (this.busy()) return;
    if (this.numberForm().invalid()) {
      this.numberError.set(this.translate()('settings.account.phones.invalid'));
      this.focus('#add-phone-input');
      return;
    }
    this.numberError.set('');
    this.busy.set(true);
    const { country, number } = this.model();
    this.workflow
      .sendCode(this.accountId(), country, number)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => this.codeSent(result));
  }

  submitCode(code: string): void {
    const sent = this.sent;
    if (this.busy() || !sent) return;
    this.busy.set(true);
    this.resent.set(false);
    this.codeError.set('');
    const check$ = this.codeAccepted
      ? of<PhoneCodeCheck>({ kind: 'verified' })
      : this.workflow.submitCode(sent.pending, code);
    check$
      .pipe(
        switchMap((check) => {
          if (check.kind !== 'verified') return of(check);
          this.codeAccepted = true;
          return this.workflow.add(sent.pending, this.prompts);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((result) => this.confirmed(result, sent));
  }

  resend(): void {
    const sent = this.sent;
    if (this.busy() || !sent) return;
    this.busy.set(true);
    this.workflow
      .resendCode(sent.pending)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((result) => this.codeResent(result));
  }

  submitPassword(password: string): void {
    if (this.prompts.answerPassword(password))
      this.step.set({ kind: 'working' });
  }

  confirmInBrowserDone(): void {
    if (this.prompts.answerBrowser(true)) this.step.set({ kind: 'working' });
  }

  /** Back to the code step; the workflow sees the re-authentication cancelled. */
  back(): void {
    this.prompts.abandon();
  }

  private codeSent(result: PhoneCodeResult): void {
    this.busy.set(false);
    if (result.kind === 'refused') {
      this.numberError.set(this.message(result));
      return;
    }
    this.showCodeStep(result.pending);
  }

  private codeResent(result: PhoneCodeResult): void {
    this.busy.set(false);
    if (result.kind === 'refused') {
      this.resent.set(false);
      this.codeError.set(this.message(result));
      this.waitOut(this.resendWaitMs, result);
      return;
    }
    this.codeError.set('');
    this.resent.set(true);
    this.showCodeStep(result.pending);
  }

  private showCodeStep(pending: PendingPhone): void {
    this.codeAccepted = false;
    this.sent = { kind: 'code', pending };
    this.step.set(this.sent);
  }

  private confirmed(
    result: ContactAddressAddResult<PendingPhone>,
    sent: CodeStep,
  ): void {
    this.busy.set(false);
    if (result.kind === 'added') {
      // With a result, so the dismiss guard that holds it open while working lets go.
      this.ref?.close({
        kind: 'added',
        number: sent.pending.formatted,
      } satisfies AddPhoneClosed);
      return;
    }
    if (result.kind === 'not-verified') {
      this.codeAccepted = false;
      this.sent = { kind: 'code', pending: result.pending };
      this.codeError.set(this.message({ reason: 'wrong-code' }));
      this.step.set(this.sent);
      return;
    }
    switch (result.reason) {
      case 'cancelled':
        this.step.set(sent);
        return;
      // These keep the texted code usable, so Continue can be tried again.
      case 'wrong-code':
      case 'unreachable':
      case 'rate-limited':
      case 'failed':
        this.codeError.set(this.message(result));
        this.waitOut(this.continueWaitMs, result);
        this.step.set(sent);
        return;
      default:
        this.step.set({
          kind: 'stopped',
          reason: result.reason,
          retryAfterMs: result.retryAfterMs,
        });
    }
  }

  private message({
    reason,
    retryAfterMs,
  }: Pick<ContactAddressRefused, 'reason' | 'retryAfterMs'>): string {
    return phoneRefusalMessage(
      this.translate(),
      reason,
      this.server(),
      retryAfterMs,
    );
  }

  /** Holds an action off for as long as a rate limit asks. */
  private waitOut(
    wait: WritableSignal<number>,
    { reason, retryAfterMs }: ContactAddressRefused,
  ): void {
    if (reason !== 'rate-limited' || !retryAfterMs) return;
    wait.set(retryAfterMs);
    this.waitTimers.push(setTimeout(() => wait.set(0), retryAfterMs));
  }

  /** A field step focuses its field; any other step its heading, so the change is announced. */
  private focusStep(step: AddPhoneStep): void {
    if (step.kind === 'password') {
      this.focus('#add-phone-password');
    } else if (step.kind === 'number') {
      this.focus('#add-phone-input');
    } else if (step.kind === 'code') {
      this.focus('#add-phone-code');
    } else {
      this.focus('h2', true);
    }
  }

  private focus(selector: string, heading = false): void {
    afterNextRender(
      () => {
        const target =
          this.host.nativeElement.querySelector<HTMLElement>(selector);
        if (heading) target?.setAttribute('tabindex', '-1');
        target?.focus();
      },
      { injector: this.injector },
    );
  }
}
