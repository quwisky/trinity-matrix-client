import {
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import type {
  AttentionItem,
  BannerPrompt,
  BannerSlotKind,
} from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustService,
  TrustSlotForecastService,
  type SlotForecast,
  type TrustStatus,
} from '@trinity/data-access/trust';
import { CapabilityHealthService } from './capability-health.service';
import { PointerPressService } from './pointer-press.service';

/** The trust state the slot is decided on, and whether it is only the forecast. */
interface SlotTrust {
  readonly status: TrustStatus;
  readonly elsewhere: boolean;
  readonly forecast: boolean;
}

/** What the slot shows: which banner, and the state its content is drawn from. */
interface SlotState {
  readonly slot: BannerSlotKind | null;
  readonly trust: SlotTrust;
  readonly slidingSyncLost: string | null;
}

/**
 * The notices that ask for attention: {@link attention} lists every undismissed one, and the
 * single global banner slot still picks one of them until the banners are retired. Also holds
 * when a change to the slot may show.
 */
export class AttentionNotices {
  private readonly health = inject(CapabilityHealthService);
  private readonly trust = inject(TrustService);
  private readonly slotHeldStatus = signal(false);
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
   * The accounts the sliding sync notice is about: one restarting on classic sync first, since
   * another account stands in as active meanwhile, then the active one, then the others.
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
  private readonly liveSlidingSyncLost = computed(
    () => this.liveSlidingSyncLostAccounts()[0] ?? null,
  );
  /** Trust has reported that it cannot read this Account's status (dismissed or not). */
  private readonly trustFailed = computed(() =>
    this.health
      .problems()
      .some(
        ({ capability, operation }) =>
          capability === 'trust' && operation === 'projection',
      ),
  );
  /** The trust state the slot is decided on: the live one, or the forecast until it arrives. */
  private readonly slotTrust = computed<SlotTrust>(() => {
    const live = this.trust.status();
    if (live !== 'unknown') {
      return {
        status: live,
        elsewhere: this.trust.recoverySetupElsewhere(),
        forecast: false,
      };
    }
    // A reported Trust failure ends the forecast at once: its notice takes the slot.
    const forecast = this.trustFailed() ? null : this.slotForecast.forecast();
    if (!forecast) return { status: live, elsewhere: false, forecast: false };
    return forecast === 'setup-elsewhere'
      ? { status: 'needs-setup', elsewhere: true, forecast: true }
      : { status: forecast, elsewhere: false, forecast: true };
  });
  /**
   * The single global banner slot, by priority: a blocking capability error, then the
   * encryption prompt (the user's one pending setup step), then a limited capability
   * (non-blocking, reachable from System Status). The prompt to sign in again over keys
   * stored unencrypted sits between the encryption prompt and a limited capability, followed by
   * the notice that an account's server dropped sliding sync. Guidance to set up recovery on another
   * device is no step on this one, so it takes the slot only when nothing is limited.
   * Per-room banners sit outside this slot. Until the live trust status arrives, the
   * Account's forecast decides it the same way, so the banner that will appear holds its
   * space from the first frame.
   */
  private readonly liveSlot = computed<BannerSlotKind | null>(() => {
    if (this.hasBlocking()) return 'status';
    const { status: trust, elsewhere } = this.slotTrust();
    const limited = this.visibleEntries().length > 0;
    // Dismissed, that kind of prompt gives way; setup stays in Settings › Security.
    const prompted =
      this.encryptionDismissed().get(this.matrix.activeUserId() ?? '') !==
      promptKind(this.slotTrust());
    if (prompted && trust === 'needs-setup' && elsewhere)
      return limited ? 'status' : 'encryption';
    if (
      prompted &&
      (trust === 'needs-setup' ||
        trust === 'needs-recovery' ||
        trust === 'needs-verification')
    )
      return 'encryption';
    if (this.signInAgain()) return 'sign-in-again';
    if (this.liveSlidingSyncLost()) return 'sliding-sync-lost';
    return limited ? 'status' : null;
  });

  /**
   * The slot as rendered and the state its content is drawn from, latched together: while a
   * pointer is pressed none of them changes, so a tap never straddles the slot or its content
   * growing, shrinking or changing above it. The change applies on release.
   */
  private readonly slotState = this.settled<SlotState>(
    () => ({
      slot: this.liveSlot(),
      trust: this.slotTrust(),
      slidingSyncLost: this.liveSlidingSyncLost(),
    }),
    ({ slot }) => slot === null,
    ({ slot }) => slot === 'status' && this.hasBlocking(),
  );

  /** The slot as rendered: {@link liveSlot}, except that a change waits for a press to end. */
  readonly bannerSlot = computed(() => this.slotState().slot);
  /**
   * The encryption prompt the slot holds; `null` unless the slot is `'encryption'`. Its
   * kind is held with the slot. It is perceivable only when the live status confirms that
   * kind and the slot is not held: a forecast, and a held prompt the live status no longer
   * supports, are placeholders of the same kind and height until the press ends.
   */
  readonly bannerPrompt = computed<BannerPrompt | null>(
    () => {
      const { slot, trust } = this.slotState();
      const kind = promptKind(trust);
      if (slot !== 'encryption' || !kind) return null;
      const live = this.slotTrust();
      const confirmed =
        !trust.forecast && !live.forecast && promptKind(live) === kind;
      return { kind, placeholder: !confirmed };
    },
    {
      equal: (a, b) =>
        a === b ||
        (a !== null &&
          b !== null &&
          a.kind === b.kind &&
          a.placeholder === b.placeholder),
    },
  );
  /**
   * Whether the slot has held the status notice in this app session. Only then can a
   * prompt replace that two-action notice, so only then does the prompt keep the
   * notice's height (`placement="global"` on the banner). Sticky: the notice can take the
   * slot back at any time.
   */
  readonly bannerSlotReserved = this.slotHeldStatus.asReadonly();
  /**
   * The encryption prompt the live status asks for, whether or not the slot is showing it
   * yet: held banners still announce at once, since that moves no layout. `null` for a
   * forecast, which is not confirmed.
   */
  readonly announcedPrompt = computed<SlotForecast | null>(() => {
    const item = this.encryptionItem();
    return item && !item.forecast ? item.prompt : null;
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
    if (!this.hasBlocking() && this.visibleEntries().length > 0)
      items.push({ kind: 'limited', message: this.bannerMessage() });
    return items;
  });

  private readonly encryptionItem = computed<Extract<
    AttentionItem,
    { kind: 'encryption' }
  > | null>(() => {
    const live = this.slotTrust();
    const prompt = promptKind(live);
    // Dismissed, that kind of prompt gives way; setup stays in Settings › Security.
    const dismissed =
      this.encryptionDismissed().get(this.matrix.activeUserId() ?? '') ===
      prompt;
    return prompt && !dismissed
      ? { kind: 'encryption', prompt, forecast: live.forecast }
      : null;
  });

  /** The account the sliding sync notice is about, held with the slot while a pointer is pressed. */
  readonly slidingSyncLostAccount = computed(
    () => this.slotState().slidingSyncLost,
  );

  constructor(
    private readonly hasBlocking: Signal<boolean>,
    private readonly visibleEntries: Signal<readonly unknown[]>,
    private readonly bannerMessage: Signal<string>,
  ) {
    // Recorded as the slot changes rather than derived when read: a lazy derivation would
    // miss a notice that nobody asked about before the prompt replaced it.
    effect(() => {
      if (this.bannerSlot() === 'status') this.slotHeldStatus.set(true);
    });
    // A ready account has nothing to dismiss: a later reset prompts again.
    effect(() => {
      const { status, forecast } = this.slotTrust();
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

  settleBanner(
    want: Signal<boolean>,
    urgent: Signal<boolean> = signal(false),
  ): Signal<boolean> {
    return this.settled(
      () => want(),
      (shown) => !shown,
      () => urgent(),
    );
  }

  /** Hide the encryption prompt the person is looking at, until the app starts again. */
  dismissEncryption(): void {
    const userId = this.matrix.activeUserId();
    const kind = promptKind(this.slotState().trust);
    if (!userId || !kind) return;
    this.encryptionDismissed.update((dismissed) =>
      new Map(dismissed).set(userId, kind),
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
function promptKind({ status, elsewhere }: SlotTrust): SlotForecast | null {
  if (status === 'needs-setup' && elsewhere) return 'setup-elsewhere';
  return status === 'needs-setup' ||
    status === 'needs-recovery' ||
    status === 'needs-verification'
    ? status
    : null;
}
