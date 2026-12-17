import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
} from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { AttentionActionsService } from './attention-actions.service';
import { AttentionCardComponent } from './attention-card.component';
import { encryptionTitleKey } from './attention-titles';

type EncryptionItem = Extract<AttentionItem, { kind: 'encryption' }>;

/**
 * The encryption prompt at the top of the room list: its short title, its primary action and a
 * dismiss button. A forecast is laid out hidden, unannounced and inert, so the prompt holds its
 * space from the first frame and is revealed in place once the live status confirms it. The
 * prompt shown settles as the page decides (`settleBanner`): while a pointer is pressed it keeps
 * its kind, and a prompt the live status no longer supports stays as such a placeholder until
 * the release, so nothing changes size or action under a finger.
 */
@Component({
  selector: 'trn-encryption-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, TrnButton, AttentionCardComponent],
  templateUrl: './encryption-card.component.html',
  styleUrl: './encryption-card.component.scss',
  host: { '[attr.data-shown]': "item() ? '' : null" },
})
export class EncryptionCardComponent {
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly live = computed(
    () =>
      this.systemStatus
        .attention()
        .find((item): item is EncryptionItem => item.kind === 'encryption') ??
      null,
    {
      equal: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.prompt === b.prompt &&
          a.forecast === b.forecast),
    },
  );

  protected readonly actions = inject(AttentionActionsService);
  protected readonly encryptionTitleKey = encryptionTitleKey;

  readonly item = this.systemStatus.settleBanner(this.live);
  /**
   * A forecast, or a held prompt the live status does not confirm (yet): laid out only. A
   * forecast confirmed during a press is revealed on the release.
   */
  readonly pending = computed(() => {
    const live = this.live();
    const shown = this.item();
    return (
      !live ||
      live.forecast ||
      !shown ||
      shown.forecast ||
      live.prompt !== shown.prompt
    );
  });
  readonly primary = computed(() => {
    const item = this.item();
    return item ? this.actions.encryptionActions(item.prompt)[0] : null;
  });
}
