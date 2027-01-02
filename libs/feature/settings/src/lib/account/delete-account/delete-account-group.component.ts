import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { Subject, startWith, switchMap, tap } from 'rxjs';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import {
  ACCOUNT_DELETION_LAUNCHER,
  type AccountDeletionOutcome,
} from '@trinity/platform-native';
import { DeleteAccountDialogComponent } from './delete-account-dialog.component';
import { pageOpenFailure } from '../../shared/page-open-failure';
import { SettingsRetryComponent } from '../../shared/settings-retry/settings-retry.component';
import { settingsTranslator } from '../../shared/settings-translator';
import { pageHost } from '../page-host';
import { refusalMessage, serverNameOf } from './delete-account.copy';

/**
 * Settings › Account › Delete account. In-app on a server with the legacy account API;
 * a link to the provider's page on an OAuth 2.0 server, which is where deletion lives there.
 */
@Component({
  selector: 'trn-delete-account-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './delete-account-group.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    SettingsRetryComponent,
    TrnActionAvailability,
    TrnButton,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnSettingsGroupComponent,
  ],
})
export class DeleteAccountGroupComponent {
  private readonly launcher = inject(ACCOUNT_DELETION_LAUNCHER);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly retries = new Subject<void>();
  private readonly translate = settingsTranslator();
  private readonly sayPageNotOpened = pageOpenFailure();
  /** What a screen reader hears about Try again; the visible text alone isn't announced. */
  protected readonly announcement = signal('');

  protected readonly mentionHistoryAtRisk = signal(false);

  readonly accountId = input.required<string>();

  /** How deletion works on this account's server; null until the server has answered. */
  readonly plan = toSignal(
    toObservable(this.accountId).pipe(
      tap(() => {
        this.providerOpened.set(false);
        this.checkMessage.set(null);
        this.announcement.set('');
      }),
      switchMap((id) =>
        this.retries.pipe(
          startWith(undefined),
          switchMap((_, retry) => {
            const plan = this.launcher.plan(id);
            return retry === 0
              ? plan.pipe(startWith(null))
              : plan.pipe(
                  tap(({ kind }) =>
                    this.announcement.set(
                      this.translate()(
                        kind === 'unknown'
                          ? 'settings.account.delete.planStillFailed'
                          : 'settings.account.delete.planLoaded',
                      ),
                    ),
                  ),
                );
          }),
        ),
      ),
    ),
    { initialValue: null },
  );

  readonly providerOpened = signal(false);
  readonly checking = signal(false);
  readonly checkMessage = signal<string | null>(null);

  protected readonly server = computed(() => serverNameOf(this.accountId()));
  protected readonly providerHost = computed(() => {
    const plan = this.plan();
    return plan?.kind === 'provider' && plan.url ? pageHost(plan.url) : null;
  });

  /** Ask the server again after it could not be reached. */
  retryPlan(): void {
    this.announcement.set(this.translate()('settings.account.tryingAgain'));
    this.retries.next();
  }

  openDialog(): void {
    this.surfaces.open(DeleteAccountDialogComponent, {
      ariaDescribedBy: 'delete-account-body',
      autoFocus: '[data-autofocus]',
      inputs: { accountId: this.accountId() },
      dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
    });
  }

  openProvider(): void {
    const plan = this.plan();
    if (plan?.kind !== 'provider' || !plan.url) return;
    // True on an unread count: removing the deleted account deletes whatever is there.
    this.lifecycle
      .hasMentionHistory(this.accountId(), true)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((has) => this.mentionHistoryAtRisk.set(has));
    this.launcher
      .openProvider(this.accountId(), plan.url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (opened) this.providerOpened.set(true);
        else this.sayPageNotOpened();
      });
  }

  checkNow(): void {
    this.checking.set(true);
    this.checkMessage.set(null);
    this.launcher
      .checkDeletion(this.accountId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        this.checking.set(false);
        this.checkMessage.set(this.checkResult(outcome));
      });
  }

  private checkResult(outcome: AccountDeletionOutcome): string | null {
    const text = this.translate();
    switch (outcome.kind) {
      case 'deleted':
        return null;
      case 'kept':
        return outcome.reason === 'still-active'
          ? text('settings.account.delete.stillExists')
          : refusalMessage(text, outcome.reason, this.server());
      case 'unconfirmed':
        return text('settings.account.delete.unconfirmed');
    }
  }
}
