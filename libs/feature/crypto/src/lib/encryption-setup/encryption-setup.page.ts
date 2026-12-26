import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { cryptoText } from '../crypto-text';
import {
  filter,
  firstValueFrom,
  merge,
  Subject,
  tap,
  type Observable,
} from 'rxjs';
import { TrnAlertService } from '@trinity/components/overlay';
import { TrnButton } from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrustOperationError,
  TrustService,
  TrustUnfinishedWorkService,
  type AccountPasswordPrompt,
  type TrustRecovery,
} from '@trinity/data-access/trust';
import { resolveInternalReturnTo, runWithBusy } from '@trinity/util/ui';
import {
  PageHeaderComponent,
  TrnCardImports,
} from '@trinity/components/navigation-layout';
import { RecoveryKeySaveComponent } from '../recovery-key-save/recovery-key-save.component';
import {
  confirmLeaving,
  type LeaveRisk,
} from '../recovery-key-save/leave-confirmation';
import { errorText } from '@trinity/util/matrix';

/**
 * First-device encryption setup. Triggers {@link TrustService.setUp}, answering its UIA
 * password challenge, then shows the generated recovery key once behind an explicit
 * "I've saved it" gate. The key is held only in a signal for this view and never
 * persisted.
 */
@Component({
  selector: 'trn-encryption-setup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: 'encryption-setup.page.html',
  styleUrls: ['encryption-setup.page.scss'],
  providers: [provideTranslocoScope('crypto')],
  imports: [
    TranslocoDirective,
    TrnCardImports,
    PageHeaderComponent,
    TrnButton,
    TrnSpinnerComponent,
    RecoveryKeySaveComponent,
  ],
})
export class EncryptionSetupPage {
  private readonly crypto = inject(TrustService);
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly router = inject(Router);
  private readonly alert = inject(TrnAlertService);
  private readonly text = cryptoText();
  private readonly destroyRef = inject(DestroyRef);
  private readonly switchedAccount$ = toObservable(
    this.crypto.activeAccountId,
  ).pipe(filter((active) => active !== this.accountId));
  private readonly left$ = new Subject<void>();
  /** Also on leaving: on a phone a switch destroys this routed page before the Account changes. */
  private readonly gone$ = merge(this.switchedAccount$, this.left$);
  private readonly stopOnLeave = this.destroyRef.onDestroy(() =>
    this.left$.next(),
  );

  /** What the last failed setup said the user can do about it; cleared by the next try. */
  private readonly failureRecovery = signal<TrustRecovery | null>(null);

  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  /**
   * Whether the error's answer lives in Security settings: a refused setup on an Account
   * whose identity is held elsewhere says to verify or reset, and both live there.
   */
  readonly offerSecuritySettings = computed(() => {
    const recovery = this.failureRecovery();
    return (
      this.error() !== null &&
      (recovery === 'verify-another-device' ||
        recovery === 'review-security-settings')
    );
  });

  /**
   * The Account this screen was opened for: the one its opener named (`?account=`), else
   * the one on screen when it was built. The screen outlives an Account switch (a
   * notification click, a deep link), and must not set up the Account that replaced this
   * one, nor show that Account's recovery key as this one's.
   */
  readonly accountId =
    this.params.get('account') || this.crypto.activeAccountId();

  /** The generated recovery key — shown once, never persisted. */
  readonly recoveryKey = signal<string | null>(null);

  /** Another tab that asks for this session must not reload the key away. */
  private readonly releaseKey = this.destroyRef.onDestroy(
    inject(TrustUnfinishedWorkService).hold(() => this.recoveryKey() !== null),
  );

  /**
   * A key is on screen and the last failure is one a retry answers; trying again reuses
   * that key. A refusal withdraws the offer (its answer is in Security settings).
   */
  readonly unfinished = computed(
    () =>
      this.error() !== null &&
      this.recoveryKey() !== null &&
      this.failureRecovery() === 'retry',
  );

  /** Bootstrap cross-signing, secret storage and key backup. */
  setUp(): void {
    this.failureRecovery.set(null);
    if (this.accountId !== this.crypto.activeAccountId()) {
      this.error.set(this.text('crypto.setup.switchedAccount'));
      return;
    }
    const setUp = this.crypto.setUp(this.promptPassword).pipe(
      tap({
        error: (err: unknown) => {
          if (!(err instanceof TrustOperationError)) {
            return;
          }
          this.failureRecovery.set(err.recovery);
          if (err.recoveryKey) {
            this.recoveryKey.set(err.recoveryKey);
          } else if (err.kind === 'invalid-secret') {
            // The key on screen is provably not the account's: stop offering it.
            this.recoveryKey.set(null);
          }
        },
      }),
    );
    this.withBusy(setUp).subscribe((key) => {
      this.recoveryKey.set(key);
    });
  }

  /** Go to Security settings, where verifying this device and the reset both live. */
  openSecuritySettings(): void {
    void this.router.navigateByUrl('/settings/security');
  }

  /** Go back without setting up; the route's guard asks before anything is lost. */
  protected leave(): void {
    void this.router.navigateByUrl(
      resolveInternalReturnTo(this.params.get('returnTo')),
      { replaceUrl: true },
    );
  }

  /** Leave for the app once the user has saved their recovery key. */
  finish(): void {
    // Drop our reference to the key as early as possible.
    this.recoveryKey.set(null);
    void this.router.navigateByUrl('/rooms', { replaceUrl: true });
  }

  /**
   * Whether leaving right now would throw something away.
   *
   * Leaving mid-setup is the worse case: unsubscribing does not abort
   * {@link TrustService.setUp} (a promise behind `defer`), so it still provisions 4S and
   * a key backup whose only recovery key went to a gone subscriber, and Settings →
   * Security then reports the account as secured, and nothing ever prompts the user to
   * fix it. A key already on screen is checked first only because it is one press from
   * being saved.
   *
   * `busy` proxies "setup in flight" only because {@link setUp} is this page's only
   * action; the unlock page has two and needs a separate signal.
   */
  private leaveWouldDiscard(): LeaveRisk | null {
    if (this.recoveryKey()) {
      return 'unsaved-key';
    }
    return this.busy() ? 'setup-in-flight' : null;
  }

  /**
   * Whether it is safe to leave, asking the user when it is not.
   *
   * Called by the route guard, since the browser's back button would otherwise dismiss
   * the page silently. Fails towards staying, like the unlock page's guard.
   */
  confirmLeave(): Observable<boolean> {
    return confirmLeaving(this.alert, this.text, this.leaveWouldDiscard());
  }

  /**
   * Answers the SDK's UIA password challenge. The SDK may invoke this zero times
   * (server completes without UIA) or repeatedly (wrong password); each call shows
   * a fresh password alert. Resolving `null` cancels the whole setup. It names the Account
   * being set up and closes as cancelled once another Account is on screen: setup has
   * uploaded nothing yet and drops an answer given after the switch.
   */
  private readonly promptPassword: AccountPasswordPrompt = (accountId) =>
    firstValueFrom(
      this.alert.prompt$({
        header: this.text('crypto.setup.password.header'),
        message: this.text('crypto.setup.password.message', {
          accountId,
        }),
        placeholder: this.text('crypto.setup.password.placeholder'),
        confirmText: this.text('crypto.setup.password.confirm'),
        inputType: 'password',
        closeWhen: this.gone$,
      }),
    );

  private withBusy<T>(source: Observable<T>): Observable<T> {
    return runWithBusy(source, {
      busy: this.busy,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.text),
    });
  }
}
