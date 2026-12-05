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
  signal,
  viewChild,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { FormField, disabled, form } from '@angular/forms/signals';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  Observable,
  catchError,
  finalize,
  forkJoin,
  map,
  of,
  switchMap,
  take,
  throwError,
} from 'rxjs';
import {
  TrnButton,
  TrnFieldImports,
  TrnInput,
  TrnPasswordInputComponent,
} from '@trinity/components/controls';
import { TrnCardImports } from '@trinity/components/navigation-layout';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  ReauthAccountMismatchError,
  UnacceptableAccountError,
  AuthService,
  AUTHENTICATION_HOMESERVER_DISCOVERY,
  NewDeviceSignInCancelledError,
  OidcStateStore,
  QrSignInAvailability,
  UnprotectedStorageDeclinedError,
  RegistrationService,
  SignInRedirectService,
  isPartOfServer,
  matchesPinnedProvider,
  type LoginMode,
  type AuthMetadata,
  type RegistrationAvailability,
} from '@trinity/data-access/auth';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
  MENTION_HISTORY_LOSS,
} from '@trinity/data-access/accounts';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ACCOUNT_REMOVAL_LAUNCHER,
  AppRestartService,
  BUG_REPORT_LAUNCHER,
  SessionStorageService,
  isNativeAndroid,
  nativeCryptoHost,
} from '@trinity/platform-native';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  HTTPError,
  MatrixError,
  describeMatrixRequestFailure,
  type OidcSessionBinding,
} from '@trinity/util/matrix';
import { isImeKeydown, runWithBusy } from '@trinity/util/ui';
import {
  CLEAR_DATA_MISTYPED_MESSAGE,
  CLEAR_DATA_RESIDUE_WARNING,
  confirmClearDataIntent,
  installationResetFailureMessage,
} from './clear-all-data';
import { AuthCardComponent } from '../auth-card/auth-card.component';
import {
  accountEstablishmentError,
  signInDestination,
} from '../account-establishment-outcome';
import { QrSignInPanelComponent } from './qr-sign-in-panel/qr-sign-in-panel.component';

const ACCOUNT_NOT_STORED = 'That account is no longer stored.';
const DISCOVERY_FALLBACK =
  "We couldn't find a homeserver at that address. Check it and try again.";
const SIGN_IN_FALLBACK = "We couldn't sign you in. Try again.";
const REMOVAL_FAILED = 'Unable to remove this account right now.';
const REMOVAL_STILL_RUNNING =
  'Removal is still running. If this page doesn’t change, restart Trinity.';

/**
 * Plain-language text for a failed discovery or sign-in request. A 401/403 from the
 * login endpoint means refused credentials, not "no permission", so it is mapped here.
 * Anything unrecognised gets the fallback: raw SDK messages carry status lines and URLs.
 */
function describeSignInError(error: unknown, fallback: string): string {
  if (
    error instanceof ReauthAccountMismatchError ||
    error instanceof UnacceptableAccountError ||
    error instanceof NewDeviceSignInCancelledError ||
    error instanceof UnprotectedStorageDeclinedError ||
    (error instanceof Error && error.message === ACCOUNT_NOT_STORED)
  ) {
    return error.message;
  }
  if (error instanceof MatrixError && error.errcode === 'M_USER_DEACTIVATED') {
    return 'This account has been deleted.';
  }
  if (
    error instanceof HTTPError &&
    (error.httpStatus === 401 ||
      error.httpStatus === 403 ||
      (error instanceof MatrixError && error.errcode === 'M_FORBIDDEN'))
  ) {
    return 'Incorrect username or password.';
  }
  return describeMatrixRequestFailure(error, fallback).message;
}

/** A URL's host as shown to the user, or the value itself when it is not a URL. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

@Component({
  selector: 'trn-login',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: 'login.page.html',
  styleUrl: 'login.page.scss',
  imports: [
    AuthCardComponent,
    FormField,
    QrSignInPanelComponent,
    RouterLink,
    TrnButton,
    TrnCardImports,
    TrnFieldImports,
    TrnInput,
    TrnPasswordInputComponent,
    TrnSpinnerComponent,
  ],
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly discovery = inject(AUTHENTICATION_HOMESERVER_DISCOVERY);
  private readonly registration = inject(RegistrationService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly signInRedirect = inject(SignInRedirectService);
  private readonly oidcState = inject(OidcStateStore);
  private readonly qrAvailability = inject(QrSignInAvailability);
  private readonly storage = inject(SessionStorageService);
  private readonly alert = inject(TrnAlertService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly restart = inject(AppRestartService);
  private readonly accountRemoval = inject(ACCOUNT_REMOVAL_LAUNCHER);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly bugReport = inject(BUG_REPORT_LAUNCHER, { optional: true });
  private readonly qrSignInButton =
    viewChild<ElementRef<HTMLButtonElement>>('qrSignInButton');
  private readonly usernameInput =
    viewChild<ElementRef<HTMLInputElement>>('usernameInput');
  private readonly deletedNoticeHeading =
    viewChild<ElementRef<HTMLElement>>('deletedNotice');
  private readonly passwordResetNoticeHeading = viewChild<
    ElementRef<HTMLElement>
  >('passwordResetNotice');
  private readonly otherSiteNotice =
    viewChild<ElementRef<HTMLElement>>('otherSiteNotice');
  private readonly subtitle = viewChild<ElementRef<HTMLElement>>('subtitle');
  private readonly deletion = inject(ACCOUNT_DELETION_LAUNCHER, {
    optional: true,
  });

  /** The account whose deletion left none behind; its confirmation is read first. */
  readonly deletedAccountId: Signal<string | null> =
    this.deletion?.deletedNotice ?? signal(null);

  /** Navigation state, not a query param, so a reload does not repeat the notice. */
  readonly passwordReset =
    this.router.currentNavigation()?.extras.state?.['passwordReset'] === true;

  /** `/login?add` — add a second account instead of replacing the current one. */
  readonly addMode = this.route.snapshot.queryParamMap.has('add');
  /** Report a bug needs the app's launcher; a host without one leaves it out. */
  readonly canReportBug = this.bugReport !== null;
  /** `/login?reauth=<userId>` — re-authenticate a soft-logged-out account (add mode,
   * reusing its device so no re-verification is needed). */
  readonly reauthUserId = signal<string | null>(
    this.route.snapshot.queryParamMap.get('reauth'),
  );
  /** An OAuth re-auth may be the only page left with no live account: it offers removal. */
  readonly reauthRemovable = signal(false);
  readonly removing = signal(false);
  /** Cancel opens `/rooms`, and with no live account the guard sends a re-auth straight back. */
  readonly canCancel = computed(
    () =>
      this.addMode ||
      (!!this.reauthUserId() && this.accounts.hasActiveAccount()),
  );
  /** In re-auth, the provider binding the account signed in with. */
  private reauthBinding: OidcSessionBinding | null = null;
  /** The stored device id to re-authenticate, in re-auth mode. */
  private reauthDeviceId: string | null = null;
  /** The server discovery resolved from what the person entered. */
  private enteredServerName: string | null = null;
  /**
   * `&device=new` on a re-auth: sign in as a new device even when the stored one could be
   * reused. A store created without a key stays unencrypted on its own device, and a device
   * the server deleted can't publish its keys again; a new device gets a new store, and saving
   * it removes the old one.
   */
  readonly reauthAsNewDevice = signal(
    this.route.snapshot.queryParamMap.get('device') === 'new',
  );

  private readonly reauthHasMentionHistory = signal(false);
  /** The stored keys can't be unlocked here, so this re-auth moves to a new device silently. */
  private readonly reauthMovesDevice = signal(false);
  /** A sign-in on a new device replaces the old one's store, and its mention history with it. */
  readonly reauthDeletesMentionHistory = computed(
    () =>
      !!this.reauthUserId() &&
      this.reauthHasMentionHistory() &&
      (this.reauthAsNewDevice() || this.reauthMovesDevice()),
  );
  protected readonly mentionHistoryLoss = MENTION_HISTORY_LOSS;

  /**
   * Accounts stored on this device, for the erase confirmation to name: `/login?add` is
   * reachable while accounts are live, so erasing would take them with it.
   */
  private readonly storedUserIds = signal<readonly string[] | null>(null);

  constructor() {
    // Sweep an abandoned OIDC stash: the TTL is only enforced on read, so an abandoned
    // login leaves a PKCE code_verifier on disk until something peeks. A stash inside its
    // TTL (even from another tab) is untouched. Best-effort: a rejected read must not
    // surface as an unhandled rejection.
    void this.oidcState.peek().catch(() => undefined);

    this.storage
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (records) => this.storedUserIds.set(records.map((r) => r.userId)),
        // Stays null on failure, which the confirmation renders as "any accounts signed in
        // will be signed out": an unreadable registry is a state this button exists for,
        // and silence would read as "nothing is signed in".
        error: () => undefined,
      });

    const reauth = this.reauthUserId();
    if (reauth) {
      this.credentials.update((current) => ({ ...current, username: reauth }));
      this.lifecycle
        // True on an unread count: a move to a new device deletes whatever is there.
        .hasMentionHistory(reauth, true)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((has) => this.reauthHasMentionHistory.set(has));
      this.withBusy(
        this.storage.record(reauth).pipe(
          switchMap((record) => {
            if (!record) {
              // With no live account there is no Cancel, so this page would offer only Erase.
              if (!this.accounts.hasActiveAccount()) {
                this.reauthUserId.set(null);
                this.credentials.update((c) => ({ ...c, username: '' }));
                void this.router.navigateByUrl('/login', { replaceUrl: true });
              }
              return throwError(() => new Error(ACCOUNT_NOT_STORED));
            }
            this.baseUrl.set(record.baseUrl);
            this.reauthBinding = record.oidc ?? null;
            this.reauthRemovable.set(!!record.oidc);
            // Reuse the device unless its stored keys can no longer be unlocked here:
            // then only a new device, with a new store and key, can sign back in.
            const reusable = this.reauthAsNewDevice()
              ? of(null)
              : this.storage.reusableDeviceId(record).pipe(
                  // The same device would reopen the same store and fail again, a loop of
                  // sign-ins, when another build's backend made it or its native key is gone.
                  switchMap((deviceId) =>
                    deviceId !== null
                      ? nativeCryptoHost().then(async (host) =>
                          (record.cryptoBackend === 'native') !==
                            (host !== null) ||
                          (record.cryptoBackend === 'native' &&
                            (await host?.keyLost(record)))
                            ? null
                            : deviceId,
                        )
                      : of(deviceId),
                  ),
                );
            return reusable.pipe(
              // A read that fails proves nothing, so the device is kept, as an unreachable
              // key is: only a key known to be gone moves the account to a new device.
              catchError(() => of(record.deviceId)),
              switchMap((deviceId) => {
                this.reauthDeviceId = deviceId;
                this.reauthMovesDevice.set(deviceId === null);
                return this.discoverCapabilities(record.baseUrl);
              }),
            );
          }),
        ),
        this.error,
        DISCOVERY_FALLBACK,
      ).subscribe(({ flows, oidc, registration }) =>
        this.applyFlows(flows, oidc, registration),
      );
    }

    effect(() => {
      if (this.deletedAccountId()) {
        afterNextRender(
          () => this.deletedNoticeHeading()?.nativeElement.focus(),
          { injector: this.injector },
        );
      }
    });
    if (this.passwordReset) {
      afterNextRender(
        () => this.passwordResetNoticeHeading()?.nativeElement.focus(),
        { injector: this.injector },
      );
    }
    this.destroyRef.onDestroy(() => {
      if (this.deletedAccountId()) this.deletion?.dismissDeletedNotice();
    });

    // The username step appears after discovery, and a document flushes `autofocus` only
    // once (on the homeserver step), so focus it programmatically.
    effect(() => {
      if (this.passwordSupported()) {
        afterNextRender(() => this.usernameInput()?.nativeElement.focus(), {
          injector: this.injector,
        });
      }
    });
  }

  /** Re-auth and add both keep the other accounts; a plain login replaces them. */
  private loginMode(): LoginMode {
    return this.addMode || this.reauthUserId() ? 'add' : 'replace';
  }

  readonly baseUrl = signal<string | null>(null);
  readonly ssoSupported = signal(false);
  /** The homeserver offers legacy SSO, but this app can't (Android). */
  readonly ssoUnavailable = signal(false);
  readonly ssoUnavailableNotice = isNativeAndroid()
    ? "This server's single sign-on isn't supported in the Android app yet. Sign in on the web or desktop app."
    : "This server's single sign-on isn't available in this app. Sign in on the web or desktop app.";
  readonly passwordSupported = signal(false);
  readonly registrationAvailability =
    signal<RegistrationAvailability>('unknown');
  readonly oidcMetadata = signal<AuthMetadata | null>(null);
  readonly oidcSupported = computed(() => this.oidcMetadata() !== null);
  /** Whether the OIDC provider supports account creation (MSC2965 `prompt=create`). */
  readonly oidcRegistrationSupported = computed(
    () =>
      this.oidcMetadata()?.prompt_values_supported?.includes('create') ?? false,
  );

  /**
   * A sign-in held until the user confirms a provider on another site than the
   * homeserver, with the hosts the confirmation names. Null when none is waiting.
   */
  readonly otherSiteSignIn = signal<{
    readonly prompt?: string;
    /** The held sign-in shows a QR code instead of redirecting. */
    readonly qr?: true;
    readonly provider: string;
    readonly homeserver: string;
  } | null>(null);

  /** The server can take a QR sign-in; never offered in re-auth, which keeps its device. */
  readonly qrSignInSupported = signal(false);
  /** The QR panel and the server it signs in to; it replaces the sign-in choices while open. */
  readonly showingQr = signal<{
    readonly homeserverUrl: string;
    readonly serverName: string;
  } | null>(null);

  readonly busy = signal(false);
  /** Page-level failures with no field to attach to (erase, re-auth loading). */
  readonly error = signal<string | null>(null);
  /** Why discovery failed, shown beside the homeserver field. */
  readonly homeserverError = signal<string | null>(null);
  /** Why sign-in failed, shown beside the password field. */
  readonly credentialsError = signal<string | null>(null);
  /**
   * The factory reset in flight, separate from {@link busy} on purpose: the escape hatch
   * must stay reachable while `busy` is stuck (unreachable homeserver; set from first
   * paint on `/login?reauth=`).
   */
  readonly erasing = signal(false);

  // Two forms because the page is two steps; the credentials step only exists once
  // discovery reports a password flow. Declared after `busy`, which the schemas read.
  //
  // Disabled rules live in the schema: Signal Forms owns disabled state, and binding
  // [disabled] on a [formField] node is a compile error (NG8022).
  // Prefilled only: discovering a server straight from a link would put an arbitrary
  // server's password form in front of the person without them choosing it.
  private readonly homeserverModel = signal({
    homeserver:
      this.route.snapshot.queryParamMap.get('homeserver')?.trim() ||
      'matrix.org',
  });
  readonly homeserverForm = form(this.homeserverModel, (path) => {
    disabled(path.homeserver, { when: () => this.busy() });
  });
  private readonly credentials = signal({ username: '', password: '' });
  readonly credentialsForm = form(this.credentials, (path) => {
    // In re-auth the pre-filled username must stay fixed.
    disabled(path.username, {
      when: () => this.busy() || !!this.reauthUserId(),
    });
    disabled(path.password, { when: () => this.busy() });
  });

  /** Enter in a field submits, but not the Enter that confirms an IME candidate, nor a held key. */
  protected submitsOnEnter(event: Event): boolean {
    return !isImeKeydown(event) && !(event as KeyboardEvent).repeat;
  }

  /** Step 1: resolve the homeserver and discover its login flows and OIDC config. */
  discover(): void {
    this.withBusy(
      this.discovery
        .discover(this.homeserverModel().homeserver)
        .pipe(
          switchMap(({ domain, baseUrl }) =>
            this.discoverCapabilities(baseUrl).pipe(
              map((res) => ({ domain, baseUrl, ...res })),
            ),
          ),
        ),
      this.homeserverError,
      DISCOVERY_FALLBACK,
    ).subscribe(({ domain, baseUrl, flows, oidc, registration }) => {
      this.enteredServerName = domain;
      this.baseUrl.set(baseUrl);
      this.applyFlows(flows, oidc, registration);
      this.qrAvailability
        .supports(baseUrl)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((supported) => this.qrSignInSupported.set(supported));
    });
  }

  /**
   * Discover login flows and OIDC config in parallel. A failing `loginFlows()` must not
   * hide an OIDC provider (an OIDC-native homeserver may not serve legacy `/login`), so
   * its error degrades to "no flows".
   */
  private discoverCapabilities(baseUrl: string): Observable<{
    flows: string[];
    oidc: AuthMetadata | null;
    registration: RegistrationAvailability;
  }> {
    return forkJoin({
      flows: this.auth
        .getSupportedFlows(baseUrl)
        .pipe(catchError(() => of<string[]>([]))),
      oidc: this.auth.getDelegatedAuthConfig(baseUrl),
    }).pipe(
      switchMap(({ flows, oidc }) => {
        // Delegated OIDC owns registration; only a legacy password homeserver needs the
        // availability GET.
        if (oidc || !flows.includes('m.login.password')) {
          return of({ flows, oidc, registration: 'unknown' as const });
        }
        return this.registration
          .getAvailability(baseUrl)
          .pipe(map((registration) => ({ flows, oidc, registration })));
      }),
    );
  }

  /**
   * An OIDC-native homeserver owns credentials at the provider, so prefer its "Continue"
   * button and suppress password/SSO (a mid-migration homeserver may still advertise
   * m.login.sso).
   */
  private applyFlows(
    flows: string[],
    oidc: AuthMetadata | null,
    registration: RegistrationAvailability = 'unknown',
  ): void {
    this.oidcMetadata.set(oidc);
    this.registrationAvailability.set(registration);
    this.passwordSupported.set(!oidc && flows.includes('m.login.password'));
    const sso = !oidc && flows.includes('m.login.sso');
    const ssoAvailable = this.signInRedirect.ssoAvailable();
    this.ssoSupported.set(sso && ssoAvailable);
    this.ssoUnavailable.set(sso && !ssoAvailable);
    if (
      !oidc &&
      !this.passwordSupported() &&
      !this.ssoSupported() &&
      !this.ssoUnavailable()
    ) {
      this.error.set(
        "This homeserver doesn't offer a sign-in method Trinity supports.",
      );
    }
  }

  /** Continue from the shared homeserver step into legacy Matrix registration. */
  startRegistration(): void {
    if (this.registrationAvailability() !== 'open' || this.reauthUserId()) {
      return;
    }
    void this.router.navigate(['/register'], {
      queryParams: {
        homeserver: this.homeserverModel().homeserver,
        ...(this.addMode ? { add: '' } : {}),
      },
    });
  }

  /** Step 2a: password login. */
  loginPassword(): void {
    const baseUrl = this.baseUrl();
    if (!baseUrl) return;
    this.withBusy(
      this.auth.loginWithPassword(
        baseUrl,
        this.credentials().username,
        this.credentials().password,
        this.loginMode(),
        this.reauthDeviceId ?? undefined,
        this.reauthUserId() ?? undefined,
        this.enteredServerName ?? undefined,
      ),
      this.credentialsError,
      SIGN_IN_FALLBACK,
    ).subscribe((outcome) => {
      const error = accountEstablishmentError(outcome);
      if (error) {
        this.credentialsError.set(error);
        // The checks kept the device, but its store proved unusable: retry as a new one.
        if (
          outcome.kind === 'failed' &&
          (outcome.failure === 'crypto-store-key-lost' ||
            outcome.failure === 'crypto-backend-mismatch') &&
          this.reauthDeviceId
        ) {
          this.reauthDeviceId = null;
          this.reauthMovesDevice.set(true);
        }
        return;
      }
      if (outcome.kind === 'new-device-required') {
        // The router keeps this page across `/login` URLs, so it won't read the new one.
        this.reauthAsNewDevice.set(true);
        this.reauthDeviceId = null;
        // The same form stays on screen, so only focus tells a screen reader what changed.
        afterNextRender(() => this.subtitle()?.nativeElement.focus(), {
          injector: this.injector,
        });
      }
      void this.router.navigateByUrl(signInDestination(outcome), {
        replaceUrl: true,
      });
    });
  }

  /** Show a QR code, after the same provider check as {@link startOidc}. */
  startQr(): void {
    const baseUrl = this.baseUrl();
    const metadata = this.oidcMetadata();
    if (!baseUrl || !metadata?.issuer) return;
    if (!this.holdForOtherSite(baseUrl, metadata, { qr: true })) {
      this.openQr();
    }
  }

  private openQr(): void {
    const homeserverUrl = this.baseUrl();
    const serverName = this.enteredServerName;
    if (homeserverUrl && serverName) {
      this.showingQr.set({ homeserverUrl, serverName });
    }
  }

  /** Leave the QR panel; focus returns to the button that opened it. */
  closeQr(): void {
    this.showingQr.set(null);
    afterNextRender(() => this.qrSignInButton()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  /** A QR sign-in finished; an unverified device gets the app's usual verify prompt. */
  qrSignedIn(): void {
    void this.router.navigateByUrl('/rooms', { replaceUrl: true });
  }

  /** Abandon adding an account and return to the app. */
  cancelAdd(): void {
    void this.router.navigateByUrl('/rooms');
  }

  /** With no live account left, restarts: the router keeps this page across `/login` URLs. */
  removeReauthAccount(): void {
    const accountId = this.reauthUserId();
    if (!accountId) return;
    this.error.set(null);
    this.removing.set(true);
    // Still running: a second press would only find the account gone.
    let running = false;
    this.accountRemoval
      .remove(accountId)
      .pipe(
        finalize(() => this.removing.set(running)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((outcome) => {
        running = outcome.kind === 'still-running';
        if (outcome.kind === 'failed') {
          this.error.set(REMOVAL_FAILED);
        } else if (running) {
          this.error.set(REMOVAL_STILL_RUNNING);
        } else if (outcome.kind === 'removed') {
          if (this.accounts.hasActiveAccount()) {
            void this.router.navigateByUrl('/rooms', { replaceUrl: true });
          } else {
            this.restart.restart();
          }
        }
      });
  }

  /** Step 2b: SSO — hand off to the homeserver's SSO page. */
  startSso(): void {
    const baseUrl = this.baseUrl();
    if (!baseUrl || !this.signInRedirect.ssoAvailable()) return;
    this.withBusy(
      this.signInRedirect.startSso(
        baseUrl,
        this.loginMode(),
        this.reauthDeviceId ?? undefined,
        this.reauthUserId() ?? undefined,
      ),
      this.error,
      SIGN_IN_FALLBACK,
    ).subscribe();
  }

  /**
   * Step 2c: OIDC — hand off to the provider; `prompt: 'create'` opens its registration.
   * A sign-in page, token or revocation endpoint, or issuer outside the server waits for
   * {@link confirmOtherSite}, unless re-auth finds the provider the account signed in with.
   */
  startOidc(prompt?: string): void {
    const baseUrl = this.baseUrl();
    const metadata = this.oidcMetadata();
    if (!baseUrl || !metadata?.issuer) {
      return;
    }
    if (
      this.reauthBinding &&
      matchesPinnedProvider(metadata, this.reauthBinding)
    ) {
      this.redirectToProvider(baseUrl, metadata, prompt);
      return;
    }
    if (!this.holdForOtherSite(baseUrl, metadata, prompt ? { prompt } : {})) {
      this.redirectToProvider(baseUrl, metadata, prompt);
    }
  }

  /**
   * Holds `held` for {@link confirmOtherSite} when a provider endpoint or the issuer is
   * outside the server; true when it did.
   */
  private holdForOtherSite(
    baseUrl: string,
    metadata: AuthMetadata,
    held: { readonly prompt?: string; readonly qr?: true },
  ): boolean {
    // Re-auth has no server name entered, so the homeserver's own host stands in.
    const server = this.enteredServerName ?? new URL(baseUrl).host;
    const outside = [
      metadata.authorization_endpoint,
      metadata.token_endpoint,
      metadata.revocation_endpoint,
      metadata.device_authorization_endpoint,
      metadata.issuer,
    ]
      .filter((url) => url !== undefined)
      .find((url) => !isPartOfServer(url, server));
    if (outside === undefined) return false;
    this.otherSiteSignIn.set({
      ...held,
      provider: hostOf(outside),
      homeserver: hostOf(`https://${server.replace(/^\/+/, '')}`),
    });
    afterNextRender(() => this.otherSiteNotice()?.nativeElement.focus(), {
      injector: this.injector,
    });
    return true;
  }

  /** Continue the held sign-in with the provider on another site. */
  confirmOtherSite(): void {
    const held = this.otherSiteSignIn();
    const baseUrl = this.baseUrl();
    const metadata = this.oidcMetadata();
    this.otherSiteSignIn.set(null);
    if (held?.qr) {
      this.openQr();
    } else if (held && baseUrl && metadata) {
      this.redirectToProvider(baseUrl, metadata, held.prompt);
    }
  }

  /** Drop the held sign-in and return to the sign-in choices. */
  cancelOtherSite(): void {
    this.otherSiteSignIn.set(null);
  }

  private redirectToProvider(
    baseUrl: string,
    metadata: AuthMetadata,
    prompt?: string,
  ): void {
    this.withBusy(
      this.signInRedirect.startOidc({
        baseUrl,
        metadata,
        mode: this.loginMode(),
        ...(prompt ? { prompt } : {}),
        // Re-auth reuses the stored device (no fresh verification); the callback must see
        // this same account return.
        ...(this.reauthDeviceId ? { deviceId: this.reauthDeviceId } : {}),
        expectedUserId: this.reauthUserId(),
      }),
      this.error,
      SIGN_IN_FALLBACK,
    ).subscribe();
  }

  /** Report a bug without signing in; here because Settings is behind `authGuard`. */
  reportBug(): void {
    this.bugReport?.open();
  }

  /**
   * Erase everything Trinity has stored on this device, then restart into a clean app.
   * Lives here because Settings is behind `authGuard`.
   *
   * Not wrapped in `withBusy`: `runWithBusy` turns a failure into `EMPTY`, so `next` would
   * never run and the app would silently not restart after its data is gone.
   */
  clearAllData(): void {
    confirmClearDataIntent(this.alert, this.storedUserIds())
      .pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe((intent) => {
        if (intent === 'cancelled') {
          return;
        }
        if (intent === 'mistyped') {
          this.error.set(CLEAR_DATA_MISTYPED_MESSAGE);
          return;
        }

        this.beginInstallationReset();
      });
  }

  private beginInstallationReset(): void {
    this.error.set(null);
    this.erasing.set(true);
    // Account Runtime owns the attempt: it continues if this observer detaches, and a
    // reopened surface joins it.
    this.accounts
      .resetInstallation()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        if (outcome.kind === 'partial-cleanup') {
          console.warn(
            CLEAR_DATA_RESIDUE_WARNING,
            outcome.issues.map((issue) => ({
              scope: issue.scope,
              recovery: issue.recovery,
            })),
          );
        }
        const failure = installationResetFailureMessage(outcome);
        if (failure === null) {
          // `erasing` stays true: a second press would race the restart.
          this.restart.restart();
          return;
        }
        this.erasing.set(false);
        this.error.set(failure);
      });
  }

  /** Wrap a one-shot action with shared busy/error handling. */
  private withBusy<T>(
    source: Observable<T>,
    error: WritableSignal<string | null>,
    fallback: string,
  ): Observable<T> {
    return runWithBusy(
      source,
      { busy: this.busy, error, destroyRef: this.destroyRef },
      { formatError: (err) => describeSignInError(err, fallback) },
    );
  }
}
