import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import {
  BannerComponent,
  type TrnBannerPlacement,
} from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import { AttentionActionsService } from '../attention/attention-actions.service';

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
  private readonly attention = inject(AttentionActionsService);

  readonly visible = computed(
    () => this.systemStatus.bannerSlot() === 'sign-in-again',
  );

  readonly placement = computed<TrnBannerPlacement>(() =>
    this.systemStatus.bannerSlotReserved() ? 'global' : 'inline',
  );

  signInAgain(): void {
    this.attention.signInAgain();
  }

  dismiss(): void {
    this.systemStatus.dismissSignInAgain();
  }
}
