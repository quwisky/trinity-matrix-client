import { Injectable, inject, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { Observable, ReplaySubject, defer, finalize, map, tap } from 'rxjs';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  AccountDeletionWorkflow,
  type AccountDeletionResult,
  type AccountSignOutOutcome,
} from '@trinity/data-access/accounts';
import { AuthService, deletionLink } from '@trinity/data-access/auth';
import {
  MatrixClientService,
  type ServerLogoutHold,
} from '@trinity/data-access/matrix-client';
import {
  ExternalBrowserService,
  type AccountDeletionLauncher,
  type AccountDeletionOutcome,
  type AccountDeletionPlan,
  type AccountDeletionPrompts,
} from '@trinity/platform-native';
import { AccountRemovalLauncherAdapter } from './account-removal-launcher.adapter';

const DELETED_TOAST_MS = 8000;

/** How long after its provider's page was opened a dead token still means the account was deleted. */
const PROVIDER_PAGE_MS = 15 * 60_000;

/**
 * `ACCOUNT_DELETION_LAUNCHER`: Settings › Account's "Delete account". Once the server has
 * deleted the account, the move to the next account or to sign-in and its message belong
 * to this flow: the dialog and Settings that asked are closed by it.
 */
@Injectable({ providedIn: 'root' })
export class AccountDeletionLauncherAdapter implements AccountDeletionLauncher {
  private readonly transloco = inject(TranslocoService);
  private readonly workflow = inject(AccountDeletionWorkflow);
  private readonly auth = inject(AuthService);
  private readonly matrix = inject(MatrixClientService);
  private readonly browser = inject(ExternalBrowserService);
  private readonly toast = inject(TrnToastService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly router = inject(Router);
  private readonly removal = inject(AccountRemovalLauncherAdapter);

  /** Accounts handed to their provider's page this session, by account id. */
  private readonly providerHolds = new Map<
    string,
    { readonly hold: ServerLogoutHold; readonly openedAt: number }
  >();
  /** Accounts whose deletion has been presented, so two detections say it once. */
  private readonly presented = new Set<string>();
  private readonly notice = signal<string | null>(null);
  readonly deletedNotice = this.notice.asReadonly();

  constructor() {
    // A deletion left unconfirmed can settle later, after its dialog has gone.
    this.workflow.lateDeletions
      .pipe(takeUntilDestroyed())
      .subscribe((result) => this.settle(result));
  }

  plan(accountId: string): Observable<AccountDeletionPlan> {
    return this.auth.accountManagementFor(accountId).pipe(
      map((api): AccountDeletionPlan => {
        if (api.kind === 'legacy') return { kind: 'in-app' };
        if (api.kind === 'unknown') return { kind: 'unknown' };
        return {
          kind: 'provider',
          url: api.management ? deletionLink(api.management) : null,
        };
      }),
    );
  }

  delete(request: {
    readonly accountId: string;
    readonly erase: boolean;
    readonly prompts: AccountDeletionPrompts;
  }): Observable<AccountDeletionOutcome> {
    const { prompts } = request;
    return this.owned(
      this.workflow.delete({
        accountId: request.accountId,
        erase: request.erase,
        stages: {
          password: (context) => prompts.password(context),
          confirmInBrowser: (step) => prompts.confirmInBrowser(step),
        },
      }),
    );
  }

  checkDeletion(accountId: string): Observable<AccountDeletionOutcome> {
    return this.owned(this.workflow.checkDeletion(accountId));
  }

  openProvider(accountId: string, url: string): Observable<boolean> {
    return defer(() => {
      const previous = this.providerHolds.get(accountId);
      const hold = previous?.hold.isHeld()
        ? previous.hold
        : this.matrix.holdServerLogout(accountId, {
            onTokenDied: () => this.finishAtProvider(accountId),
            onSignedInAgain: () => this.expectNoDeletion(accountId),
          });
      this.providerHolds.set(accountId, { hold, openedAt: Date.now() });
      // Followed to its end even when Settings closes first.
      const outcome = new ReplaySubject<boolean>(1);
      this.browser
        .open(url)
        .pipe(
          tap((opened) => {
            if (opened) return;
            if (previous?.hold === hold) {
              this.providerHolds.set(accountId, previous);
            } else {
              this.expectNoDeletion(accountId);
            }
          }),
        )
        .subscribe(outcome);
      return outcome;
    });
  }

  dismissDeletedNotice(): void {
    this.notice.set(null);
  }

  /** From here on the session's end is an ordinary one, which keeps the keys on this device. */
  private expectNoDeletion(accountId: string): void {
    const held = this.providerHolds.get(accountId);
    this.providerHolds.delete(accountId);
    held?.hold.release({ deleted: false });
  }

  /**
   * The provider revoked the token. Without the hold this would be the plain hard-logout
   * wipe, which cannot claim a deletion: only a page Trinity opened a short time ago makes it one.
   */
  private finishAtProvider(accountId: string): void {
    const held = this.providerHolds.get(accountId);
    if (!held) return;
    const { hold, openedAt } = held;
    // Compared when the token dies, not timed: a timer stands still while the computer sleeps.
    if (Date.now() - openedAt > PROVIDER_PAGE_MS) {
      this.expectNoDeletion(accountId);
      return;
    }
    let deleted = true;
    this.owned(this.workflow.removeDeleted(accountId, hold))
      .pipe(
        tap((outcome) => (deleted = outcome.kind === 'deleted')),
        finalize(() => {
          this.providerHolds.delete(accountId);
          hold.release({ deleted });
        }),
      )
      .subscribe();
  }

  /** Runs the request to its end even when the dialog that asked has gone. */
  private owned(
    source: Observable<AccountDeletionResult>,
  ): Observable<AccountDeletionOutcome> {
    const outcome = new ReplaySubject<AccountDeletionOutcome>(1);
    source.pipe(map((result) => this.settle(result))).subscribe(outcome);
    return outcome.asObservable();
  }

  private settle(result: AccountDeletionResult): AccountDeletionOutcome {
    switch (result.kind) {
      case 'deleted':
        this.present(result.accountId, result.cleanup);
        return { kind: 'deleted' };
      case 'kept':
        if (result.reason === 'still-active') {
          this.expectNoDeletion(result.accountId);
        }
        return result.retryAfterMs === undefined
          ? { kind: 'kept', reason: result.reason }
          : {
              kind: 'kept',
              reason: result.reason,
              retryAfterMs: result.retryAfterMs,
            };
      case 'unconfirmed':
        return { kind: 'unconfirmed' };
    }
  }

  private present(accountId: string, cleanup: AccountSignOutOutcome): void {
    if (this.presented.has(accountId)) return;
    this.presented.add(accountId);
    this.providerHolds.get(accountId)?.hold.release({ deleted: true });
    this.providerHolds.delete(accountId);
    // Deliberate even for a late deletion: open surfaces may belong to the deleted account.
    this.surfaces.closeAll();
    const settled =
      cleanup.kind === 'ready' || cleanup.kind === 'partial-cleanup'
        ? cleanup
        : null;
    const next = settled
      ? settled.activeAccountId
      : (this.matrix.accountIds().find((id) => id !== accountId) ?? null);
    const complete = cleanup.kind === 'ready';
    if (!next) {
      this.notice.set(accountId);
      void this.router.navigateByUrl('/login', { replaceUrl: true });
      if (complete) return;
    } else {
      void this.router.navigateByUrl('/', { replaceUrl: true });
    }
    if (cleanup.kind === 'uncertain-cleanup') {
      this.removal.reportStillRunning(
        accountId,
        this.transloco.translate('accountDeletion.stillRemoving', {
          accountId,
        }),
      );
      return;
    }
    if (
      cleanup.kind === 'partial-cleanup' &&
      cleanup.issues.some(({ recovery }) => recovery === 'retry-sign-out')
    ) {
      this.removal.offerRetry(
        this.transloco.translate('accountDeletion.incomplete', { accountId }),
        cleanup,
      );
      return;
    }
    this.toast.show(
      complete
        ? this.transloco.translate('accountDeletion.nowUsing', {
            accountId,
            next,
          })
        : this.transloco.translate('accountDeletion.incomplete', { accountId }),
      { duration: DELETED_TOAST_MS, variant: complete ? 'success' : 'danger' },
    );
  }
}
