import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { BannerComponent } from '@trinity/components/generic-content';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { IdentityChangeActionsComponent } from './identity-change-actions.component';
import { identityChangeSentence } from './identity-change-copy';
import { IdentityChangeReviewComponent } from './identity-change-review.component';
import { roomsTranslator } from '../shared/rooms-translator';
import { RoomIdentityChangesService } from './room-identity-changes.service';

/**
 * Room banner while any member of the open encrypted room has an unanswered identity change.
 * One person is named with their actions; several are summed up with a Review list. The
 * Account's own changed identity comes first, as it stops messages in every encrypted room.
 */
@Component({
  selector: 'trn-identity-change-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    BannerComponent,
    IdentityChangeActionsComponent,
    TrnButton,
    TrnIconComponent,
  ],
  templateUrl: './identity-change-banner.component.html',
})
export class IdentityChangeBannerComponent {
  private readonly runtime = inject(ConversationRuntime);
  private readonly changesService = inject(RoomIdentityChangesService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = roomsTranslator('roomSettings');

  private readonly key = computed(() => this.runtime.focused()?.key ?? null);
  protected readonly changes = computed(() =>
    this.changesService.changes(this.key()),
  );
  protected readonly ownChanged = computed(() =>
    this.changesService.ownChanged(this.key()),
  );
  protected readonly message = computed(() => {
    if (this.ownChanged()) {
      return this.translate()('roomSettings.identity.ownChanged');
    }
    const changes = this.changes();
    if (changes.length === 0) return '';
    const [only] = changes;
    return changes.length === 1 && only
      ? identityChangeSentence(only, this.translate())
      : this.translate()(
          changes.some(({ trust }) => trust === 'verified-identity-changed')
            ? 'roomSettings.identity.peopleChangedStopped'
            : 'roomSettings.identity.peopleChanged',
          { count: changes.length },
        );
  });

  /** The person's own identity changed: verifying this device settles it. */
  readonly verifyDevice = output<void>();

  review(): void {
    const key = this.key();
    if (!key) return;
    this.surfaces.open(IdentityChangeReviewComponent, {
      inputs: { roomKey: key },
      ariaLabel: this.translate()('roomSettings.identity.reviewTitle'),
    });
  }
}
