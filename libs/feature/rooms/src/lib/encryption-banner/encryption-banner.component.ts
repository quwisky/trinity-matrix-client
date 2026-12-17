import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  WORKSPACE_SYSTEM_STATUS,
  type SlotForecast,
} from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import {
  BannerComponent,
  type TrnBannerPlacement,
} from '@trinity/components/generic-content';
import { TrnIconComponent } from '@trinity/components/foundations';
import { BELOW_MD_QUERY, mediaQuerySignal } from '@trinity/util/ui';
import {
  AttentionActionsService,
  type EncryptionAction,
} from '../attention/attention-actions.service';
import { roomsTranslator } from '../shared/rooms-translator';

/**
 * Non-blocking prompt, dismissible for the session, shown in the rooms shell when this device's encryption
 * isn't ready (MSC4153: existing unverified devices are prompted, never blocked). Renders the
 * prompt the global banner slot holds (`bannerPrompt`), never the live trust status, so the
 * slot owner can hold the prompt while a pointer is pressed.
 * - `needs-setup`: first-time setup.
 * - `needs-recovery`: the recovery key, or verifying with another signed-in session.
 * - `needs-verification` (identity set up elsewhere, no recovery): verification only,
 *   because setup would replace that identity.
 * - `setup-elsewhere` (verified device still lacking that identity's keys): sent to the
 *   device that holds them; its only action opens Security settings.
 * Dismissing hides it until the app starts again; Settings › Security still offers every
 * action. The banner never offers the irreversible reset; that stays in Security settings,
 * behind its typed confirmation.
 * A placeholder prompt (a forecast before the live status arrives, or a held prompt the live
 * status no longer supports) is laid out hidden, unannounced and inert, so it holds its exact
 * space; a confirmed forecast is the same element, revealed in place. The status is the
 * ACTIVE account's, re-projected on an account switch. Lives in feature-rooms because the
 * module boundary forbids feature-to-feature dependencies.
 */
@Component({
  selector: 'trn-encryption-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  styleUrls: ['encryption-banner.component.scss'],
  imports: [TranslocoDirective, TrnIconComponent, TrnButton, BannerComponent],
  templateUrl: './encryption-banner.component.html',
})
export class EncryptionBannerComponent {
  private readonly attention = inject(AttentionActionsService);
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly translate = roomsTranslator();
  /** The prompt the slot holds; null when the slot holds no encryption prompt. */
  private readonly slotPrompt = this.systemStatus.bannerPrompt;
  private readonly kind = computed(() => this.slotPrompt()?.kind ?? null);

  /** The phone layout: one line, the primary action and Dismiss, on a quieter surface. */
  readonly compact = mediaQuerySignal(BELOW_MD_QUERY, inject(DestroyRef));

  /** A placeholder prompt: laid out to hold its space, but hidden, unannounced and inert. */
  readonly pending = computed(() => this.slotPrompt()?.placeholder ?? false);

  /** Lay out a prompt only while it owns the global banner slot. */
  readonly visible = computed(() => this.slotPrompt() !== null);

  /**
   * Keep the two-action notice's height only where this prompt may replace it: in a slot
   * that never held the notice the prompt replaces nothing and keeps its own height.
   */
  readonly placement = computed<TrnBannerPlacement>(() =>
    this.systemStatus.bannerSlotReserved() ? 'global' : 'inline',
  );

  readonly message = computed(() =>
    this.translate()(fullMessageKey(this.kind())),
  );

  /**
   * What a screen reader hears: the confirmed prompt, even while the slot holds it back,
   * since announcing moves nothing.
   */
  readonly announcement = computed(() => {
    const kind = this.systemStatus.announcedPrompt();
    return kind ? this.translate()(fullMessageKey(kind)) : '';
  });

  /** The same prompt in one short line; the live region still reads {@link message}. */
  readonly shortMessage = computed(() => {
    const text = this.translate();
    switch (this.kind()) {
      case 'setup-elsewhere':
        return text('rooms.encryption.short.setupElsewhere');
      case 'needs-recovery':
      case 'needs-verification':
        return text('rooms.encryption.short.unverified');
      default:
        return text('rooms.encryption.short.needsSetup');
    }
  });

  /** On a phone only the primary action shows; the others are in Settings › Security. */
  readonly shownActions = computed(() =>
    this.compact() ? this.actions().slice(0, 1) : this.actions(),
  );

  readonly actions = computed(() => {
    const kind = this.kind();
    return kind ? this.attention.encryptionActions(kind) : [];
  });

  /** Hide the prompt for this session; setup stays in Settings › Security. */
  dismiss(): void {
    this.systemStatus.dismissEncryption();
  }

  run(kind: EncryptionAction): void {
    this.attention.runEncryption(kind);
  }
}

function fullMessageKey(kind: SlotForecast | null): string {
  switch (kind) {
    case 'setup-elsewhere':
      return 'rooms.encryption.full.setupElsewhere';
    case 'needs-recovery':
      return 'rooms.encryption.full.needsRecovery';
    case 'needs-verification':
      return 'rooms.encryption.full.needsVerification';
    default:
      return 'rooms.encryption.full.needsSetup';
  }
}
