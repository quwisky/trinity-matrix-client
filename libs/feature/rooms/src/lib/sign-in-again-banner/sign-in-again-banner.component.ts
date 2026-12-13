import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import {
  BannerComponent,
  type TrnBannerPlacement,
} from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnAlertService } from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { filter, finalize, switchMap, take } from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/**
 * Asks the active account to sign in again on this device when its crypto store predates
 * store keys. The sign-in is a new device on purpose: only a new device gets a new,
 * encrypted store, and saving it removes the old unencrypted one. The global banner slot
 * decides when it shows (only with key backup on); dismissing hides it for this session.
 */
@Component({
  selector: 'trn-sign-in-again-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, TrnIconComponent, TrnButton, BannerComponent],
  templateUrl: './sign-in-again-banner.component.html',
  host: { class: 'block' },
})
export class SignInAgainBannerComponent {
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly matrix = inject(MatrixClientService);
  private readonly router = inject(Router);
  private readonly alert = inject(TrnAlertService);
  private readonly lifecycle = inject(ACCOUNT_LIFECYCLE_PORT);
  private readonly translate = injectRoomsTranslate();
  /** The question opens only after the history is read, so a second press could beat it. */
  private asking = false;
  private readonly destroyRef = inject(DestroyRef);

  readonly visible = computed(
    () => this.systemStatus.bannerSlot() === 'sign-in-again',
  );

  readonly placement = computed<TrnBannerPlacement>(() =>
    this.systemStatus.bannerSlotReserved() ? 'global' : 'inline',
  );

  /**
   * Asks first: key backup being on does not prove the person still has the recovery key,
   * and the new device can read older messages only with it or another signed-in device.
   */
  signInAgain(): void {
    const userId = this.matrix.activeUserId();
    if (!userId || this.asking) return;
    this.asking = true;
    this.lifecycle
      .hasMentionHistory(userId)
      .pipe(
        take(1),
        switchMap((hasHistory) =>
          this.alert.confirm$({
            cancelText: this.translate('rooms.signInAgain.cancel'),
            header: this.translate('rooms.signInAgain.confirmHeader'),
            message: `${this.translate('rooms.signInAgain.confirmMessage')}${hasHistory ? `\n\n${this.translate('accountCleanup.mentionHistoryLoss')}` : ''}`,
            confirmText: this.translate('rooms.signInAgain.confirmAction'),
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

  dismiss(): void {
    this.systemStatus.dismissSignInAgain();
  }
}
