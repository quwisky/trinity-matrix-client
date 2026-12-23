import {
  DestroyRef,
  ErrorHandler,
  Injectable,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceApplicationSurfaceService,
  type AttentionItem,
  type SlotForecast,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustService } from '@trinity/data-access/trust';
import { filter, finalize, switchMap, take } from 'rxjs';
import {
  injectRoomsTranslate,
  roomsTranslator,
} from '../shared/rooms-translator';

/** Which surface an encryption action opens: an encryption flow, or Security settings. */
export type EncryptionAction = 'setup' | 'unlock' | 'verify' | 'security';

/**
 * Every action an attention card offers. Provided by the rooms page, not by the dialog that
 * lists the cards, so closing the dialog never cancels an action it started.
 */
@Injectable()
export class AttentionActionsService {
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly trust = inject(TrustService);
  private readonly matrix = inject(MatrixClientService);
  private readonly router = inject(Router);
  private readonly alert = inject(TrnAlertService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly errors = inject(ErrorHandler);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translateNow = injectRoomsTranslate();
  private readonly translate = roomsTranslator();
  private readonly restartPressed = signal(false);
  /** The question opens only after the history is read, so a second press could beat it. */
  private asking = false;

  /** Waiting for every account's sends and uploads before the reload. */
  readonly restarting = this.restartPressed.asReadonly();

  switching(accountId: string): boolean {
    return this.systemStatus.switchingToClassic().has(accountId);
  }

  encryptionActions(
    prompt: SlotForecast,
  ): readonly { kind: EncryptionAction; label: string }[] {
    const text = this.translate();
    switch (prompt) {
      case 'setup-elsewhere':
        // No "Set up": it would replace the identity the other device holds. Security
        // settings explains the way out, including the confirmed reset.
        return [
          { kind: 'security', label: text('rooms.encryption.action.security') },
        ];
      case 'needs-setup':
        return [
          { kind: 'setup', label: text('rooms.encryption.action.setup') },
        ];
      case 'needs-recovery':
        return [
          { kind: 'unlock', label: text('rooms.encryption.action.unlock') },
          { kind: 'verify', label: text('rooms.encryption.action.verify') },
        ];
      case 'needs-verification':
        return [
          { kind: 'verify', label: text('rooms.encryption.action.verify') },
        ];
    }
  }

  /**
   * Open a trust surface or Security settings. The application adapter picks a modal or
   * route, keeping Router and platform policy out of this capability. A trust surface is
   * given the Account on screen at the press, so it cannot act for one that replaces it.
   */
  runEncryption(kind: EncryptionAction): void {
    const accountId = this.trust.activeAccountId();
    const request: WorkspaceApplicationSurfaceRequest =
      kind === 'security'
        ? { surface: { kind: 'settings', section: 'security' } }
        : {
            surface: { kind: 'trust', flow: kind },
            ...(accountId ? { context: { accountId } } : {}),
          };
    this.applicationSurfaces
      .open(request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /**
   * Asks first: key backup being on does not prove the person still has the recovery key,
   * and the new device can read older messages only with it or another signed-in device.
   */
  signInAgain(): void {
    const userId = this.matrix.activeUserId();
    if (!userId || this.asking) return;
    this.asking = true;
    const text = this.translateNow;
    this.lifecycle
      .hasMentionHistory(userId)
      .pipe(
        take(1),
        switchMap((hasHistory) =>
          this.alert.confirm$({
            cancelText: text('rooms.signInAgain.cancel'),
            header: text('rooms.signInAgain.confirmHeader'),
            message: `${text('rooms.signInAgain.confirmMessage')}${hasHistory ? `\n\n${text('accountCleanup.mentionHistoryLoss')}` : ''}`,
            confirmText: text('rooms.signInAgain.confirmAction'),
          }),
        ),
        finalize(() => (this.asking = false)),
        filter(Boolean),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        void this.router.navigate(['/login'], {
          queryParams: { reauth: userId, device: 'new' },
        });
      });
  }

  switchToClassic(accountId: string): void {
    this.systemStatus
      .switchToClassic(accountId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  restart(): void {
    if (this.restartPressed()) return;
    this.restartPressed.set(true);
    this.systemStatus
      .restartApp()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => {
          this.restartPressed.set(false);
          this.errors.handleError(error);
        },
      });
  }

  dismiss(item: AttentionItem): void {
    switch (item.kind) {
      case 'encryption':
        this.systemStatus.dismissEncryption(item.prompt);
        return;
      case 'sign-in-again':
        this.systemStatus.dismissSignInAgain();
        return;
      case 'sliding-sync-lost':
        this.systemStatus.dismissSlidingSyncLost(item.accountId);
        return;
      case 'account-suspended':
        // Nothing asks a homeserver whether an account is suspended, so dismissing the
        // notice also lets the account try again; a refusal brings the notice back.
        this.matrix.recheckSuspension(item.accountId);
        return;
      case 'limited':
        this.systemStatus.dismissLimited();
        return;
    }
  }
}
