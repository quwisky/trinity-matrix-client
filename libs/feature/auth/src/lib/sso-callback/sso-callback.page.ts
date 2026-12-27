import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { Location } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { ActivatedRoute, Router, type ParamMap } from '@angular/router';
import { timer } from 'rxjs';
import { TrnButton } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  AuthService,
  OidcStateStore,
  SignInRedirectService,
  SsoStateStore,
  type OidcGrantContext,
  type SignInOutcome,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { KeyedError } from '@trinity/util/matrix';
import { AuthCardComponent } from '../auth-card/auth-card.component';
import {
  accountEstablishmentError,
  knownSignInError,
  signInDestination,
} from '../account-establishment-outcome';
import { authMessageText, type AuthMessage } from '../auth-message';

function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** How long a web callback that matches no live stash waits for one that does. */
export const UNMATCHED_CALLBACK_WAIT_MS = 3_000;

/**
 * Landing route for the auth redirect, for both login flows: legacy SSO returns
 * `?loginToken=` (+ our `sso_state`), OIDC returns `?code=&state=` (or `?error=`). Each is
 * exchanged for a session using the state stashed before the redirect.
 *
 * It subscribes to the query params so a SECOND navigation still runs: the native deep
 * link reuses this component, so the genuine callback must be processed even if a forged
 * one lands first. The stash is only consumed once the callback's state matches, so a
 * forged callback (any app can fire the shared deep-link scheme) can't wipe an in-flight
 * login. A `claimed` latch makes the exchange run at most once.
 */
@Component({
  selector: 'trn-sso-callback',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sso-callback.page.html',
  providers: [provideTranslocoScope('auth')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnSpinnerComponent,
    AuthCardComponent,
  ],
})
export class SsoCallbackPage implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly matrix = inject(MatrixClientService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly ssoState = inject(SsoStateStore);
  private readonly oidcState = inject(OidcStateStore);
  private readonly signInRedirect = inject(SignInRedirectService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly errorMessage = signal<AuthMessage | null>(null);
  readonly error = authMessageText(this.errorMessage);
  /** An unmatched deep link was ignored; the genuine one may never come. */
  readonly waiting = signal(false);
  /** Set once a callback's state matches and the exchange begins; later ones are ignored. */
  private claimed = false;
  /** Tail of the serialized handler chain; see the comment in {@link ngOnInit}. */
  private inFlight: Promise<void> = Promise.resolve();
  /** The account whose reused device proved its store key lost: Back signs it in anew. */
  private newDeviceFor: string | null = null;
  /** The account the claimed callback was to sign in again; null when adding one. */
  private reauthFor: string | null = null;

  ngOnInit(): void {
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      // Serialized: `claimed` is set only after the state is verified (so a forged
      // deep-link can't lock out the genuine one), but verifying awaits, so two emissions
      // in the same tick would both pass the guard and redeem the code twice.
      .subscribe((params) => {
        this.inFlight = this.inFlight
          .then(() => this.handle(params))
          // A failure must not poison the queue. handle() reports anticipated errors, but
          // a THROW (rejecting stash read, deep-link plugin failure) escapes it, and
          // swallowing it leaves a spinner with no Back button. Skipped once a callback
          // has claimed the exchange: that one owns the outcome.
          .catch(() => {
            if (!this.claimed) {
              this.errorMessage.set({
                key: 'auth.ssoCallback.error.notCompleted',
              });
            }
          });
      });
  }

  private async handle(params: ParamMap): Promise<void> {
    if (this.claimed) {
      return;
    }
    const loginToken = params.get('loginToken');
    const code = params.get('code');
    const authError = params.get('error');
    if (!loginToken && !code && !authError) {
      // A reload or a restored tab: the answer was taken off the address.
      this.errorMessage.set({ key: 'auth.ssoCallback.error.notCompleted' });
      return;
    }

    // Strip the single-use token/code + state so they can't leak via the address bar,
    // history, or a Referer header.
    this.location.replaceState('/sso-callback');

    if (code || authError) {
      await this.completeOidc(params, code, authError);
    } else {
      await this.completeSso(params, loginToken);
    }
  }

  /** Legacy SSO: verify state, then exchange the returned `loginToken` for a session. */
  private async completeSso(
    params: ParamMap,
    loginToken: string | null,
  ): Promise<void> {
    const returnedState = params.get('sso_state');
    // Peek without clearing, so a forged callback can't wipe a live stash. The store
    // survives a native cold start, unlike sessionStorage.
    const stash = await this.ssoState.peek();
    if (!stash.state || returnedState !== stash.state) {
      this.reportUnverified(stash.state);
      return;
    }
    this.claimed = true;
    this.reauthFor = stash.expectedUserId;
    this.waiting.set(false);
    // A genuine callback is in charge: drop any message an earlier straggler left.
    this.errorMessage.set(null);
    // Best effort: the state is verified and claimed, so a failed clear must not strand it.
    await this.ssoState.clear().catch(() => undefined);

    if (!loginToken || !stash.baseUrl) {
      this.errorMessage.set({
        key: 'auth.ssoCallback.error.missingSsoToken',
      });
      return;
    }
    this.auth
      .completeSsoLogin(
        stash.baseUrl,
        loginToken,
        stash.deviceId ?? undefined,
        stash.expectedUserId ?? undefined,
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => this.finish(outcome),
        error: (err) => this.errorMessage.set(this.messageOf(err)),
      });
  }

  /** OIDC ("next-gen auth"): verify the state, then exchange the code for tokens. */
  private async completeOidc(
    params: ParamMap,
    code: string | null,
    authError: string | null,
  ): Promise<void> {
    const returnedState = params.get('state');
    const stash = await this.oidcState.peek();
    // Verify the OAuth state round-trips BEFORE consuming (defence-in-depth against a
    // forged deep-link callback that any app can fire on the shared scheme).
    if (!stash.state || returnedState !== stash.state) {
      this.reportUnverified(stash.state);
      return;
    }
    this.claimed = true;
    this.reauthFor = stash.expectedUserId;
    this.waiting.set(false);
    // A genuine callback is in charge: drop any message an earlier straggler left.
    this.errorMessage.set(null);
    // Best effort: the state is verified and claimed, so a failed clear must not strand it.
    await this.oidcState.clear().catch(() => undefined);

    if (authError) {
      const description = params.get('error_description');
      this.errorMessage.set(
        description
          ? { text: description }
          : {
              key: 'auth.ssoCallback.error.providerFailed',
              params: { error: authError },
            },
      );
      return;
    }
    // Every field is needed to rebuild the OAuth2 client; matrix-js-sdk keeps no sign-in
    // state of its own, so the stash is the only source.
    if (
      !code ||
      !stash.baseUrl ||
      !stash.redirectUri ||
      !stash.clientId ||
      !stash.deviceId ||
      !stash.codeVerifier ||
      !stash.issuer ||
      !stash.authorizationEndpoint ||
      !stash.tokenEndpoint
    ) {
      this.errorMessage.set({ key: 'auth.ssoCallback.error.missingDetails' });
      return;
    }

    // RFC 9207 `iss`: the exchange checks that the sign-in response comes from the
    // provider it started with.
    const iss = params.get('iss');
    const context: OidcGrantContext = {
      baseUrl: stash.baseUrl,
      redirectUri: stash.redirectUri,
      clientId: stash.clientId,
      deviceId: stash.deviceId,
      codeVerifier: stash.codeVerifier,
      issuer: stash.issuer,
      authorizationEndpoint: stash.authorizationEndpoint,
      tokenEndpoint: stash.tokenEndpoint,
      ...(stash.revocationEndpoint
        ? { revocationEndpoint: stash.revocationEndpoint }
        : {}),
      ...(iss !== null ? { iss } : {}),
    };
    this.auth
      .completeOidcLogin(code, context, stash.expectedUserId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => this.finish(outcome),
        error: (err) => {
          // A provider that pruned our dynamic registration fails with invalid_client
          // forever; forget the cached client id so the next attempt re-registers.
          if (/invalid_client/i.test(rawMessage(err))) {
            this.auth
              .forgetOidcClientId(context.baseUrl, context.issuer)
              .pipe(takeUntilDestroyed(this.destroyRef))
              .subscribe({ error: () => undefined });
          }
          this.errorMessage.set(this.messageOf(err));
        },
      });
  }

  /**
   * Report a callback whose state we couldn't verify. A deep link that mismatches a live
   * stash may be forged: report nothing, so the genuine one can still complete, and only offer
   * the way back. A web page load is the only callback that will come, so it is reported after a short wait.
   */
  private reportUnverified(pendingState: string | null): void {
    const report = () =>
      this.errorMessage.set({ key: 'auth.ssoCallback.error.notVerified' });
    if (!pendingState) {
      report();
      return;
    }
    if (this.signInRedirect.callbackIsDeepLink()) {
      this.waiting.set(true);
      return;
    }
    timer(UNMATCHED_CALLBACK_WAIT_MS)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (!this.claimed) report();
      });
  }

  private finish(outcome: SignInOutcome): void {
    const error = accountEstablishmentError(outcome);
    if (!error) {
      void this.router.navigateByUrl(signInDestination(outcome), {
        replaceUrl: true,
      });
      return;
    }
    this.errorMessage.set(error);
    // The checks kept the device, but its store proved unusable: the same device fails again.
    if (
      outcome.kind === 'failed' &&
      outcome.failure === 'crypto-store-key-lost'
    ) {
      this.newDeviceFor = outcome.accountId;
    }
  }

  /** Errors the auth library neither names nor keys keep their own words: the provider's, mostly. */
  private messageOf(err: unknown): AuthMessage {
    const known = knownSignInError(err);
    if (known) return known;
    return err instanceof KeyedError
      ? { key: err.messageKey, params: err.messageParams }
      : { text: rawMessage(err) };
  }

  back(): void {
    // Someone adding an account beside a live one keeps adding, and isn't sent to another
    // account's re-auth.
    const adding = !this.reauthFor && this.matrix.activeUserId();
    const target = this.reauthFor ?? this.matrix.reauthTargets()[0];
    let url = '/login';
    if (this.newDeviceFor) {
      url = `/login?reauth=${encodeURIComponent(this.newDeviceFor)}&device=new`;
    } else if (adding) url = '/login?add';
    else if (target) url = `/login?reauth=${encodeURIComponent(target)}`;
    this.router.navigateByUrl(url, { replaceUrl: true });
  }
}
