import {
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import type { AttentionItem } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustService,
  TrustSlotForecastService,
  type SlotForecast,
  type TrustStatus,
} from '@trinity/data-access/trust';
import { CapabilityHealthService } from './capability-health.service';
import { PointerPressService } from './pointer-press.service';

/** The trust state the encryption prompt is decided on, and whether it is only the forecast. */
interface PromptTrust {
  readonly status: TrustStatus;
  readonly elsewhere: boolean;
  readonly forecast: boolean;
}

/**
 * The notices that ask for attention: {@link attention} lists every undismissed one. Also
 * decides when a notice that moves the page may show ({@link settleBanner}).
 */
export class AttentionNotices {
  private readonly health = inject(CapabilityHealthService);
  private readonly trust = inject(TrustService);
  private readonly press = inject(PointerPressService);
  private readonly slotForecast = inject(TrustSlotForecastService);
  private readonly matrix = inject(MatrixClientService);
  /** Accounts whose sign-in prompt was dismissed; in memory, so it returns next session. */
  private readonly signInAgainDismissed = signal<ReadonlySet<string>>(
    new Set(),
  );
  /** Accounts whose sliding sync notice was dismissed; in memory, so it returns next session. */
  private readonly slidingSyncLostDismissed = signal<ReadonlySet<string>>(
    new Set(),
  );
  /**
   * The prompt kind each Account dismissed; in memory, so it returns next session. A prompt of
   * another kind is a new state and shows again.
   */
  private readonly encryptionDismissed = signal<
    ReadonlyMap<string, SlotForecast>
  >(new Map());
  /** The rooms shell's compact flag while it is on screen; `null` otherwise. */
  private readonly shell = signal<Signal<boolean> | null>(null);
  /** Bumped when the person switches page or room. */
  private readonly releases = signal(0);
  /**
   * The active Account's crypto store predates store keys, and only a sign-in as a new
   * device replaces it with an encrypted one. Asked only once key backup is on: the new
   * device starts without the old store's room keys.
   */
  private readonly signInAgain = computed(() => {
    const userId = this.matrix.activeUserId();
    return (
      !!userId &&
      this.matrix.cryptoStoreEncrypted() === false &&
      this.trust.keyBackupActive() === true &&
      !this.signInAgainDismissed().has(userId)
    );
  });
  /**
   * The accounts whose sliding sync notice is listed: one restarting on classic sync first,
   * since another account stands in as active meanwhile, then the active one, then the others.
   */
  private readonly liveSlidingSyncLostAccounts = computed(() => {
    const dismissed = this.slidingSyncLostDismissed();
    const lost = this.matrix
      .slidingSyncLost()
      .filter((userId) => !dismissed.has(userId));
    return [
      ...new Set([
        ...this.matrix.restarting(),
        this.matrix.activeUserId(),
        ...this.matrix.accountIds(),
      ]),
    ].filter(
      (userId): userId is string => userId !== null && lost.includes(userId),
    );
  });
  /** Trust has reported that it cannot read this Account's status (dismissed or not). */
  private readonly trustFailed = computed(() =>
    this.health
      .problems()
      .some(
        ({ capability, operation }) =>
          capability === 'trust' && operation === 'projection',
      ),
  );
  /** The trust state the prompt is decided on: the live one, or the forecast until it arrives. */
  private readonly promptTrust = computed<PromptTrust>(() => {
    const live = this.trust.status();
    if (live !== 'unknown') {
      return {
        status: live,
        elsewhere: this.trust.recoverySetupElsewhere(),
        forecast: false,
      };
    }
    // A reported Trust failure ends the forecast at once: its notice is listed instead.
    const forecast = this.trustFailed() ? null : this.slotForecast.forecast();
    if (!forecast) return { status: live, elsewhere: false, forecast: false };
    return forecast === 'setup-elsewhere'
      ? { status: 'needs-setup', elsewhere: true, forecast: true }
      : { status: forecast, elsewhere: false, forecast: true };
  });
  /** Undismissed notices in display order; a limited capability only when none blocks. */
  readonly attention = computed<readonly AttentionItem[]>(() => {
    const items: AttentionItem[] = [];
    const encryption = this.encryptionItem();
    if (encryption) items.push(encryption);
    const userId = this.matrix.activeUserId();
    if (this.signInAgain() && userId)
      items.push({ kind: 'sign-in-again', accountId: userId });
    for (const accountId of this.liveSlidingSyncLostAccounts())
      items.push({ kind: 'sliding-sync-lost', accountId });
    for (const accountId of this.matrix.suspended())
      items.push({ kind: 'account-suspended', accountId });
    if (!this.hasBlocking() && this.visibleEntries().length > 0)
      items.push({ kind: 'limited', message: this.bannerMessage() });
    return items;
  });

  private readonly encryptionItem = computed<Extract<
    AttentionItem,
    { kind: 'encryption' }
  > | null>(() => {
    const live = this.promptTrust();
    const prompt = promptKind(live);
    // Dismissed, that kind of prompt gives way; setup stays in Settings › Security.
    const dismissed =
      this.encryptionDismissed().get(this.matrix.activeUserId() ?? '') ===
      prompt;
    return prompt && !dismissed
      ? { kind: 'encryption', prompt, forecast: live.forecast }
      : null;
  });

  constructor(
    private readonly hasBlocking: Signal<boolean>,
    private readonly visibleEntries: Signal<readonly unknown[]>,
    private readonly bannerMessage: Signal<string>,
  ) {
    // A ready account has nothing to dismiss: a later reset prompts again.
    effect(() => {
      const { status, forecast } = this.promptTrust();
      const userId = this.matrix.activeUserId();
      if (
        status === 'ready' &&
        !forecast &&
        userId &&
        untracked(this.encryptionDismissed).has(userId)
      ) {
        this.encryptionDismissed.update((dismissed) => {
          const next = new Map(dismissed);
          next.delete(userId);
          return next;
        });
      }
    });
  }

  shellDisplayed(compact: Signal<boolean>): void {
    this.shell.set(compact);
  }

  shellLeft(): void {
    this.shell.set(null);
  }

  releaseLateBanners(): void {
    this.releases.update((count) => count + 1);
  }

  settleBanner<T>(
    want: Signal<T>,
    urgent: Signal<boolean> = signal(false),
  ): Signal<T> {
    return this.settled(
      () => want(),
      (value) => !value,
      () => urgent(),
    );
  }

  /** Hide this kind of encryption prompt for the active Account, until the app starts again. */
  dismissEncryption(prompt: SlotForecast): void {
    const userId = this.matrix.activeUserId();
    if (!userId) return;
    this.encryptionDismissed.update((dismissed) =>
      new Map(dismissed).set(userId, prompt),
    );
  }

  /**
   * `live`, held in two ways so nothing moves under a finger or an eye. While a pointer is
   * pressed nothing changes, and applies on release. On a compact layout with the rooms shell
   * on screen, something that appears from empty and is not `urgent` waits for the next
   * page or room switch, when nothing is being read.
   */
  private settled<T>(
    live: () => T,
    isEmpty: (value: T) => boolean,
    urgent: (value: T) => boolean,
  ): Signal<T> {
    let seen = untracked(this.releases);
    let released = false;
    return linkedSignal<{ live: T; pressed: boolean; release: number }, T>({
      source: () => ({
        live: live(),
        pressed: this.press.pressed(),
        release: this.releases(),
      }),
      computation: (source, previous) => {
        if (source.release !== seen) {
          seen = source.release;
          released = true;
        }
        if (!previous) return source.live;
        if (source.pressed) return previous.value;
        const late =
          this.shell()?.() === true &&
          isEmpty(previous.value) &&
          !isEmpty(source.live) &&
          !urgent(source.live);
        const hold = late && !released;
        released = false;
        return hold ? previous.value : source.live;
      },
    });
  }

  /** Hide the sign-in prompt for the active Account until the app starts again. */
  dismissSignInAgain(): void {
    const userId = this.matrix.activeUserId();
    if (!userId) return;
    this.signInAgainDismissed.update((dismissed) =>
      new Set(dismissed).add(userId),
    );
  }

  /** Hide the sliding sync notice for this account until the app starts again. */
  dismissSlidingSyncLost(userId: string): void {
    this.slidingSyncLostDismissed.update((dismissed) =>
      new Set(dismissed).add(userId),
    );
  }
}

/** The encryption prompt a trust state asks for, if any. */
function promptKind({ status, elsewhere }: PromptTrust): SlotForecast | null {
  if (status === 'needs-setup' && elsewhere) return 'setup-elsewhere';
  return status === 'needs-setup' ||
    status === 'needs-recovery' ||
    status === 'needs-verification'
    ? status
    : null;
}
