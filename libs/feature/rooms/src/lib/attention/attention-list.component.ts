import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
  type SlotForecast,
} from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { AttentionCardComponent } from '@trinity/components/navigation-layout';
import {
  TrnDialogActions,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  AttentionActionsService,
  type EncryptionAction,
} from './attention-actions.service';
import { encryptionTitleKey } from './attention-titles';

/**
 * The Needs attention dialog: one card per undismissed notice, with today's banner copy and
 * actions. The actions run in the rooms page's {@link AttentionActionsService}, so closing
 * the dialog never cancels one. Closes itself once nothing is left.
 */
@Component({
  selector: 'trn-attention-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogShellComponent,
    TrnDialogActions,
    AttentionCardComponent,
  ],
  templateUrl: './attention-list.component.html',
})
export class AttentionListComponent {
  private readonly systemStatus = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly matrix = inject(MatrixClientService);
  private readonly ref = inject(TrnDialogRef, { optional: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private shownKeys: readonly string[] = [];

  protected readonly actions = inject(AttentionActionsService);

  /** A forecast prompt is not confirmed yet, so it is never offered. */
  readonly items = computed(() =>
    this.systemStatus
      .attention()
      .filter((item) => item.kind !== 'encryption' || !item.forecast)
      .map((item) => ({ item, key: itemKey(item) })),
  );

  /** A restarting account is briefly out of `accountIds`, but is still signed in. */
  readonly named = computed(
    () =>
      new Set([...this.matrix.accountIds(), ...this.matrix.restarting()]).size >
      1,
  );

  /** The limited card's own action opens System status, so the footer would repeat it. */
  readonly hasLimited = computed(() =>
    this.items().some(({ item }) => item.kind === 'limited'),
  );

  constructor() {
    effect(() => {
      if (this.items().length === 0) this.ref?.close();
    });
    // A card that resolved took the focus with it: hand it to the card now in its place.
    afterRenderEffect(() => {
      const keys = this.items().map(({ key }) => key);
      const removed = this.shownKeys.findIndex((key) => !keys.includes(key));
      this.shownKeys = keys;
      const focused = document.activeElement;
      if (removed < 0 || (focused && focused !== document.body)) return;
      const cards = this.host.nativeElement.querySelectorAll('article');
      cards[Math.min(removed, cards.length - 1)]
        ?.querySelector<HTMLElement>('[trnAttentionActions]')
        ?.focus();
    });
  }

  protected readonly encryptionTitleKey = encryptionTitleKey;

  encryptionBodyKey(prompt: SlotForecast): string {
    switch (prompt) {
      case 'setup-elsewhere':
        return 'rooms.encryption.full.setupElsewhere';
      case 'needs-recovery':
        return 'rooms.encryption.full.needsRecovery';
      case 'needs-verification':
        return 'rooms.encryption.full.needsVerification';
      case 'needs-setup':
        return 'rooms.encryption.full.needsSetup';
    }
  }

  /**
   * Each of these leaves for another surface or page. The list closes first: it stays open
   * across navigation, and closing under a surface opened on top would send focus behind it.
   */
  showSystemStatus(): void {
    this.ref?.close();
    this.systemStatus.show();
  }

  runEncryption(kind: EncryptionAction): void {
    this.ref?.close();
    this.actions.runEncryption(kind);
  }

  signInAgain(): void {
    this.ref?.close();
    this.actions.signInAgain();
  }
}

function itemKey(item: AttentionItem): string {
  switch (item.kind) {
    case 'encryption':
    case 'limited':
      return item.kind;
    case 'sign-in-again':
    case 'sliding-sync-lost':
    case 'account-suspended':
      return `${item.kind}:${item.accountId}`;
  }
}
