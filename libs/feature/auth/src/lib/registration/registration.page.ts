import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnDestroy,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  FormField,
  disabled,
  email,
  form,
  required,
  submit,
  validate,
  type FieldTree,
} from '@angular/forms/signals';
import { ActivatedRoute, Router } from '@angular/router';
import { catchError, finalize, forkJoin, map, of, switchMap } from 'rxjs';
import { TrnButton, TrnFieldImports } from '@trinity/components/controls';
import { AuthCardComponent } from '../auth-card/auth-card.component';
import { TrnCardImports } from '@trinity/components/navigation-layout';
import { TrnCheckboxComponent } from '@trinity/components/controls';
import {
  TrnInput,
  TrnPasswordInputComponent,
} from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  AuthService,
  AUTHENTICATION_HOMESERVER_DISCOVERY,
  RegistrationService,
  type LoginMode,
  type RegistrationError,
  type RegistrationPolicy,
} from '@trinity/data-access/auth';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { ExternalBrowserService } from '@trinity/platform-native';
import { serverNameOfInput } from '@trinity/util/matrix';
import { isImeKeydown, shownError } from '@trinity/util/ui';
import { unacceptableAccountMessage } from '../account-establishment-outcome';
import {
  authMessageText,
  authTranslator,
  type AuthMessage,
} from '../auth-message';

const SESSION_ERROR_KEYS = {
  'no-login-session': 'auth.registration.error.noLoginSession',
  'identity-mismatch': 'auth.registration.error.identityMismatch',
  unknown: 'auth.registration.error.unsafeSession',
} as const;

/** Its message is linked to the field, so focusing it also reads the mistake out. */
function focusFirstInvalid(submitted: FieldTree<unknown>): void {
  submitted().errorSummary()[0]?.fieldTree().focusBoundControl();
}

/** Discovery found a server to register on, or the `auth` key saying why it can't. */
type Discovered = { readonly baseUrl: string } | { readonly refusal: string };

function registrationErrorMessage(error: RegistrationError): AuthMessage {
  switch (error.kind) {
    case 'rejected':
      return error.serverMessage
        ? { text: error.serverMessage }
        : { key: 'auth.registration.error.rejected' };
    case 'failed':
      return { key: 'auth.registration.error.failed' };
    case 'not-signed-in':
      return { key: 'auth.registration.error.notSignedIn' };
    case 'nothing-stored':
      return { key: 'auth.registration.error.nothingStored' };
    case 'replace-refused':
      return { key: 'auth.registration.error.replaceRefused' };
    case 'unsafe-session':
      return { key: SESSION_ERROR_KEYS[error.reason] };
    case 'unacceptable-account':
      return unacceptableAccountMessage(error.reason, error.userId);
  }
}

@Component({
  selector: 'trn-registration',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './registration.page.html',
  styleUrl: './registration.page.scss',
  providers: [provideTranslocoScope('auth')],
  imports: [
    TranslocoDirective,
    AuthCardComponent,
    FormField,
    TrnButton,
    TrnFieldImports,
    TrnCardImports,
    TrnCheckboxComponent,
    TrnInput,
    TrnPasswordInputComponent,
    TrnSpinnerComponent,
  ],
})
export class RegistrationPage implements OnDestroy {
  private readonly auth = inject(AuthService);
  private readonly discovery = inject(AUTHENTICATION_HOMESERVER_DISCOVERY);
  private readonly registration = inject(RegistrationService);
  private readonly browser = inject(ExternalBrowserService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);

  private readonly homeserverInput =
    this.route.snapshot.queryParamMap.get('homeserver')?.trim() ?? '';
  /** Also for someone already signed in who opens plain `/register`: their accounts stay. */
  readonly addMode =
    this.route.snapshot.queryParamMap.has('add') ||
    inject(AccountRuntimeService).hasActiveAccount();
  private readonly mode: LoginMode = this.addMode ? 'add' : 'replace';

  private readonly translate = authTranslator();
  /** A validation message that follows the language. */
  private readonly text = (key: string) => () => this.translate()(key);

  readonly shownError = shownError;
  readonly baseUrl = signal<string | null>(null);
  readonly discovering = signal(false);
  readonly started = signal(false);
  private readonly acceptedPolicyKeys = signal<ReadonlySet<string>>(new Set());
  private readonly openedFallbackUrl = signal<string | null>(null);
  private readonly pageError = signal<AuthMessage | null>(null);

  readonly stage = this.registration.stage;
  readonly busy = computed(
    () => this.discovering() || this.registration.busy(),
  );
  readonly error = authMessageText(
    computed(() => {
      const error = this.registration.error();
      return (
        this.pageError() ?? (error ? registrationErrorMessage(error) : null)
      );
    }),
  );
  /** The step on screen, once it can be used; focus moves to it whenever it is due again. */
  private readonly readyStep = computed(() => {
    if (this.busy() || !this.baseUrl()) return null;
    return this.started() ? this.stage().kind : 'credentials';
  });
  /** What a step moves focus to: its first field, or the sentence that explains it. */
  private readonly stepFocus = viewChild<ElementRef<HTMLElement>>('stepFocus');
  readonly stageMessage = computed(() => {
    const stage = this.stage();
    return 'message' in stage ? (stage.message ?? null) : null;
  });
  readonly fallbackOpened = computed(() => {
    const stage = this.stage();
    return stage.kind === 'fallback' && this.openedFallbackUrl() === stage.url;
  });
  readonly termsAccepted = computed(() => {
    const stage = this.stage();
    return (
      stage.kind === 'terms' &&
      stage.policies.length > 0 &&
      stage.policies.every((policy) => this.policyAccepted(policy))
    );
  });

  private readonly credentialsModel = signal({
    username: '',
    password: '',
    confirmPassword: '',
  });
  readonly credentialsForm = form(this.credentialsModel, (path) => {
    required(path.username, {
      message: this.text('auth.registration.validation.username'),
    });
    required(path.password, {
      message: this.text('auth.registration.validation.password'),
    });
    required(path.confirmPassword, {
      message: this.text('auth.registration.validation.confirmPassword'),
    });
    validate(path.confirmPassword, ({ value, valueOf }) =>
      value() === valueOf(path.password)
        ? undefined
        : {
            kind: 'passwordMismatch',
            message: this.translate()('auth.registration.validation.mismatch'),
          },
    );
    disabled(path.username, { when: () => this.busy() });
    disabled(path.password, { when: () => this.busy() });
    disabled(path.confirmPassword, { when: () => this.busy() });
  });

  private readonly emailModel = signal({ email: '' });
  readonly emailForm = form(this.emailModel, (path) => {
    required(path.email, {
      message: this.text('auth.registration.validation.email'),
    });
    email(path.email, {
      message: this.text('auth.registration.validation.emailInvalid'),
    });
    disabled(path.email, { when: () => this.busy() });
  });

  private readonly tokenModel = signal({ token: '' });
  readonly tokenForm = form(this.tokenModel, (path) => {
    required(path.token, {
      message: this.text('auth.registration.validation.token'),
    });
    disabled(path.token, { when: () => this.busy() });
  });

  constructor() {
    effect(() => {
      if (!this.readyStep()) return;
      afterNextRender(() => this.stepFocus()?.nativeElement.focus(), {
        injector: this.injector,
      });
    });
    this.discoverHomeserver();
  }

  ngOnDestroy(): void {
    this.registration.cancel();
  }

  /** Enter in a field submits, but not the Enter that confirms an IME candidate, nor a held key. */
  protected submitsOnEnter(event: Event): boolean {
    return !isImeKeydown(event) && !(event as KeyboardEvent).repeat;
  }

  /** Submit the fixed account credentials and keep the subscription through every UIA stage. */
  createAccount(): void {
    const baseUrl = this.baseUrl();
    if (!baseUrl) return;
    submit(this.credentialsForm, {
      action: async () => {
        this.acceptedPolicyKeys.set(new Set());
        this.openedFallbackUrl.set(null);
        this.started.set(true);
        this.pageError.set(null);
        this.registration
          .begin(
            baseUrl,
            this.credentialsModel().username,
            this.credentialsModel().password,
            this.registrationServerName(this.homeserverInput),
            this.mode,
          )
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe(() => this.finish());
      },
      onInvalid: focusFirstInvalid,
    });
  }

  provideEmail(): void {
    submit(this.emailForm, {
      action: async () => {
        this.registration.provideEmail(this.emailModel().email);
      },
      onInvalid: focusFirstInvalid,
    });
  }

  submitToken(): void {
    submit(this.tokenForm, {
      action: async () => {
        this.runAction(
          this.registration.submitRegistrationToken(this.tokenModel().token),
        );
      },
      onInvalid: focusFirstInvalid,
    });
  }

  acceptTerms(): void {
    if (!this.termsAccepted() || this.busy()) return;
    this.runAction(this.registration.acceptTerms());
  }

  policyAccepted(policy: RegistrationPolicy): boolean {
    return this.acceptedPolicyKeys().has(this.policyKey(policy));
  }

  togglePolicy(policy: RegistrationPolicy, accepted: boolean): void {
    const keys = new Set(this.acceptedPolicyKeys());
    const key = this.policyKey(policy);
    if (accepted) keys.add(key);
    else keys.delete(key);
    this.acceptedPolicyKeys.set(keys);
  }

  resendEmail(): void {
    this.runAction(this.registration.resendEmail());
  }

  poll(): void {
    this.runAction(this.registration.poll());
  }

  retryEstablishment(): void {
    this.registration
      .retryEstablishment()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.finish());
  }

  openPolicy(policy: RegistrationPolicy): void {
    this.openExternal(policy.url, false);
  }

  openFallback(url: string): void {
    this.openExternal(url, true);
  }

  backToLogin(): void {
    void this.router.navigate(['/login'], {
      queryParams: this.addMode ? { add: '' } : {},
    });
  }

  private discoverHomeserver(): void {
    if (!this.homeserverInput) {
      this.pageError.set({ key: 'auth.registration.error.noHomeserver' });
      return;
    }
    this.discovering.set(true);
    this.discovery
      .discover(this.homeserverInput)
      .pipe(
        switchMap(({ baseUrl }) =>
          forkJoin({
            flows: this.auth.getSupportedFlows(baseUrl),
            // An unread answer must not stop a password server, which has none to give.
            oidc: this.auth
              .getDelegatedAuthConfig(baseUrl)
              .pipe(catchError(() => of(null))),
          }).pipe(
            switchMap(({ flows, oidc }) => {
              if (oidc) {
                return of<Discovered>({
                  refusal: 'auth.registration.error.providerOwnsAccounts',
                });
              }
              if (!flows.includes('m.login.password')) {
                return of<Discovered>({
                  refusal: 'auth.registration.error.noPasswordAccounts',
                });
              }
              return this.registration.getAvailability(baseUrl).pipe(
                map((availability): Discovered =>
                  availability === 'open'
                    ? { baseUrl }
                    : {
                        refusal:
                          availability === 'closed'
                            ? 'auth.registration.error.closed'
                            : 'auth.registration.error.unconfirmed',
                      },
                ),
              );
            }),
          ),
        ),
        finalize(() => this.discovering.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          if ('refusal' in result) {
            this.pageError.set({ key: result.refusal });
            return;
          }
          this.baseUrl.set(result.baseUrl);
        },
        error: () =>
          this.pageError.set({
            key: 'auth.registration.error.discoveryFailed',
          }),
      });
  }

  private runAction(source: ReturnType<RegistrationService['poll']>): void {
    source.pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
  }

  private openExternal(url: string, fallback: boolean): void {
    this.browser
      .open(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (opened) {
          if (fallback) this.openedFallbackUrl.set(url);
          return;
        }
        this.pageError.set({ key: 'auth.registration.error.browserFailed' });
      });
  }

  private finish(): void {
    void this.router.navigateByUrl('/encryption/setup', { replaceUrl: true });
  }

  private policyKey(policy: RegistrationPolicy): string {
    return `${policy.id}\u0000${policy.version}\u0000${policy.url}`;
  }

  /** Mirror homeserver discovery's accepted domain / MXID input into its server name. */
  private registrationServerName(input: string): string {
    try {
      const url = new URL(input);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        // A direct base URL's transport port need not be part of the Matrix server name.
        return url.hostname;
      }
    } catch {
      // Domain and MXID inputs are handled below.
    }
    return serverNameOfInput(input);
  }
}
