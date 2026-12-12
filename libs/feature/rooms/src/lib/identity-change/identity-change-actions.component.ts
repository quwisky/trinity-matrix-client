import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { IdentityChangeActionsService } from './identity-change-actions.service';
import type { IdentityChange } from './room-identity-changes.service';
import { VerifyNeedsSetupComponent } from '../shared/verify-needs-setup.component';

/**
 * The buttons answering one person's changed identity, by what changed. Each is named with the
 * person, so a list of them stays distinct to a screen reader.
 */
@Component({
  selector: 'trn-identity-change-actions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [TranslocoDirective, TrnButton, VerifyNeedsSetupComponent],
  host: { class: 'inline-flex flex-wrap gap-2' },
  template: `
    <ng-container *transloco="let t">
      @if (change().trust === 'identity-changed') {
        <button
          trnBtn
          size="sm"
          type="button"
          [disabled]="!!pending()"
          [attr.aria-label]="
            t('roomSettings.identity.acknowledgeNamed', { name: change().name })
          "
          (click)="actions.acknowledge(change())"
          data-testid="identity-acknowledge"
        >
          {{
            pending() === 'acknowledge'
              ? t('roomSettings.identity.acknowledging')
              : t('roomSettings.identity.acknowledge')
          }}
        </button>
      } @else {
        @if (actions.verifyBlocked()) {
          <trn-verify-needs-setup
            class="w-full"
            (opened)="setupOpened.emit()"
          />
        } @else {
          <button
            trnBtn
            size="sm"
            type="button"
            [disabled]="!!pending()"
            [attr.aria-label]="
              t('roomSettings.identity.verifyAgainNamed', {
                name: change().name,
              })
            "
            (click)="verifyAgain()"
            data-testid="identity-verify-again"
          >
            {{
              pending() === 'verify'
                ? t('roomSettings.identity.starting')
                : t('roomSettings.identity.verifyAgain')
            }}
          </button>
        }
        <button
          trnBtn
          size="sm"
          variant="secondary"
          presentation="outline"
          type="button"
          [disabled]="!!pending()"
          [attr.aria-label]="
            t('roomSettings.identity.withdrawNamed', { name: change().name })
          "
          (click)="actions.withdraw(change())"
          data-testid="identity-withdraw"
        >
          {{
            pending() === 'withdraw'
              ? t('roomSettings.identity.withdrawing')
              : t('roomSettings.identity.withdraw')
          }}
        </button>
      }
    </ng-container>
  `,
})
export class IdentityChangeActionsComponent {
  protected readonly actions = inject(IdentityChangeActionsService);

  readonly change =
    input.required<
      Pick<IdentityChange, 'accountId' | 'userId' | 'name' | 'trust'>
    >();
  /** The host starts verification itself (the member card), via {@link verifyRequested}. */
  readonly delegateVerify = input(false);

  readonly verifyRequested = output<void>();
  /** Verification started here; the host can close so it isn't covered. */
  readonly verificationStarted = output<void>();
  /** A trust flow is opening from here; the host can close so it isn't covered. */
  readonly setupOpened = output<void>();

  protected readonly pending = computed(() =>
    this.actions.pending(this.change().userId),
  );

  protected verifyAgain(): void {
    if (this.delegateVerify()) {
      this.verifyRequested.emit();
      return;
    }
    this.actions.verifyAgain(this.change(), () =>
      this.verificationStarted.emit(),
    );
  }
}
