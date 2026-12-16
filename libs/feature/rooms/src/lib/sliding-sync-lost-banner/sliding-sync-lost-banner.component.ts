import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ErrorHandler,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  BannerComponent,
  type TrnBannerPlacement,
} from '@trinity/components/generic-content';
import { MatrixClientService } from '@trinity/data-access/matrix-client';

/**
 * Tells the person that an account's server stopped offering sliding sync, and offers to
 * move that account to classic sync or to restart Trinity. The global banner slot decides
 * when it shows and for which account; dismissing hides it for that account this session.
 */
@Component({
  selector: 'trn-sliding-sync-lost-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, TrnIconComponent, TrnButton, BannerComponent],
  templateUrl: './sliding-sync-lost-banner.component.html',
  host: { class: 'block' },
})
export class SlidingSyncLostBannerComponent {
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly matrix = inject(MatrixClientService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly errors = inject(ErrorHandler);
  private readonly restartPressed = signal(false);

  /** The account the notice is about; `null` while the slot holds another banner. */
  readonly account = computed(() =>
    this.systemStatus.bannerSlot() === 'sliding-sync-lost'
      ? this.systemStatus.slidingSyncLostAccount()
      : null,
  );

  /** A restarting account is briefly out of `accountIds`, but is still signed in. */
  readonly named = computed(
    () =>
      new Set([...this.matrix.accountIds(), ...this.matrix.restarting()]).size >
      1,
  );

  readonly switching = computed(() => {
    const account = this.account();
    return !!account && this.systemStatus.switchingToClassic().has(account);
  });

  /** Waiting for every account's sends and uploads before the reload. */
  readonly restarting = this.restartPressed.asReadonly();

  readonly placement = computed<TrnBannerPlacement>(() =>
    this.systemStatus.bannerSlotReserved() ? 'global' : 'inline',
  );

  switchToClassic(): void {
    const account = this.account();
    if (!account) return;
    this.systemStatus
      .switchToClassic(account)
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

  dismiss(): void {
    const account = this.account();
    if (account) this.systemStatus.dismissSlidingSyncLost(account);
  }
}
