import {
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import {
  BUILD_INFO,
  isElectronRenderer,
  isInstalledNativePlatform,
  isNativeIos,
} from '@trinity/platform-native';
import type { CapabilityRecoveryOutcome } from '@trinity/runtime/projection';
import { take } from 'rxjs';
import { ApplicationRuntimeService } from './application-runtime.service';
import { AttentionNotices } from './attention-notices';
import {
  CapabilityHealthService,
  type ApplicationCapabilityHealth,
} from './capability-health.service';
import {
  CAPABILITY_GROUPS,
  capabilityStatusCopy,
  type CapabilityGroup,
  type CapabilityStatusCopy,
} from './capability-status.catalog';
import { commonTranslator } from '@trinity/runtime/i18n';
import {
  secondaryRecoveryLabel,
  startupBlockerConsequence,
  startupRecoveryLabel,
  startupSettlementOrder,
  startupStatusEntry,
  type StartupStatusEntry,
} from './startup-status.copy';
import { SystemStatusVisibilityService } from './system-status-visibility.service';

export { secondaryRecoveryLabel, type StartupStatusEntry };

export interface CapabilityStatusEntry {
  readonly problem: ApplicationCapabilityHealth;
  readonly group: CapabilityGroup;
  /** The catalog's text in the active language; `capability` is the group's name. */
  readonly copy: Readonly<Record<keyof CapabilityStatusCopy, string>>;
  readonly account: {
    readonly id: string;
    readonly name: string;
    readonly avatarMxc: string | null;
    readonly initial: string;
  } | null;
  readonly recovery: CapabilityRecoveryOutcome | null;
}

export interface CapabilityStatusGroup {
  readonly id: CapabilityGroup;
  readonly capability: string;
  readonly entries: readonly CapabilityStatusEntry[];
}

/** Application-owned presentation state; no names or Account ids enter diagnostics. */
@Injectable({ providedIn: 'root' })
export class CapabilityStatusService {
  private readonly health = inject(CapabilityHealthService);
  private readonly runtime = inject(ApplicationRuntimeService);
  private readonly identities = inject(AccountIdentitiesService);
  private readonly build = inject(BUILD_INFO);
  private readonly visibility = inject(SystemStatusVisibilityService);
  private readonly dismissed = signal<ReadonlyMap<string, string>>(new Map());
  private readonly copied = signal(false);
  private readonly t = commonTranslator();

  readonly open = this.visibility.open;
  readonly copyConfirmed = this.copied.asReadonly();
  readonly entries = computed(() =>
    this.health.problems().map((problem) => this.entry(problem)),
  );
  readonly visibleEntries = computed(() =>
    this.entries().filter(
      ({ problem, recovery }) =>
        problem.severity === 'blocking' ||
        this.dismissed().get(problem.reference) !==
          occurrenceSignature(problem, recovery),
    ),
  );
  /** Names what is limited: the one problem's heading, or up to two capability names. */
  readonly bannerMessage = computed(() => {
    const entries = this.visibleEntries();
    if (entries.length === 0) return '';
    if (entries.length === 1) {
      return this.t('status.banner.single', {
        heading: entries[0]!.copy.heading,
      });
    }
    const [first, second, ...more] = [
      ...new Set(entries.map(({ group }) => group)),
    ]
      .sort((a, b) => orderOf(a) - orderOf(b))
      .map((group) => this.t(`status.capability.${group}`));
    if (second === undefined) {
      return this.t('status.banner.limitedOne', { first });
    }
    return more.length > 0
      ? this.t('status.banner.limitedMore', {
          first,
          second,
          rest: more.length,
        })
      : this.t('status.banner.limitedTwo', { first, second });
  });
  readonly groups = computed<readonly CapabilityStatusGroup[]>(() => {
    const groups = new Map<CapabilityGroup, CapabilityStatusEntry[]>();
    for (const entry of this.entries()) {
      const list = groups.get(entry.group) ?? [];
      list.push(entry);
      groups.set(entry.group, list);
    }
    return [...groups]
      .map(([id, entries]) => ({
        id,
        capability: this.t(`status.capability.${id}`),
        entries,
      }))
      .sort((a, b) => orderOf(a.id) - orderOf(b.id));
  });
  readonly startupBlockers = computed<readonly StartupStatusEntry[]>(() => {
    const state = this.runtime.state();
    if (state.phase !== 'blocked') return [];
    const blocked = state.settlements
      .filter((settlement) => settlement.status === 'blocked')
      .sort(startupSettlementOrder);
    const entries: readonly StartupStatusEntry[] =
      blocked.length > 0
        ? blocked.map(startupStatusEntry)
        : [
            {
              producer: 'runtime',
              stage: state.failure.stage,
              heading: 'startup.blocked.title',
              consequence: startupBlockerConsequence(state.failure.recovery),
            },
          ];
    return entries.map((entry) => ({
      ...entry,
      heading: this.t(entry.heading),
      consequence: this.t(entry.consequence),
    }));
  });
  readonly startupRecovery = computed(() => {
    const state = this.runtime.state();
    return state.phase === 'blocked'
      ? this.t(startupRecoveryLabel(state.failure.recovery))
      : null;
  });
  /** The confirmed second way out of a blocked startup, when the failure offers one. */
  readonly startupSecondaryRecovery = computed(() => {
    const state = this.runtime.state();
    return state.phase === 'blocked' && state.failure.secondaryRecovery
      ? this.t(secondaryRecoveryLabel(state.failure.secondaryRecovery))
      : null;
  });
  readonly actionableCount = computed(
    () =>
      new Set(this.health.problems().map(({ reference }) => reference)).size +
      this.startupBlockers().length,
  );
  readonly hasBlocking = computed(() =>
    this.visibleEntries().some(
      ({ problem }) => problem.severity === 'blocking',
    ),
  );
  /** The blocking problem's one-line text; `null` when nothing blocks. */
  readonly blockingMessage = computed(() =>
    this.hasBlocking() ? this.bannerMessage() : null,
  );
  private readonly banner = new AttentionNotices(
    this.hasBlocking,
    this.visibleEntries,
    this.bannerMessage,
  );
  readonly attention = this.banner.attention;
  readonly bannerSlot = this.banner.bannerSlot;
  readonly bannerPrompt = this.banner.bannerPrompt;
  readonly bannerSlotReserved = this.banner.bannerSlotReserved;
  readonly announcedPrompt = this.banner.announcedPrompt;
  readonly slidingSyncLostAccount = this.banner.slidingSyncLostAccount;
  readonly recoveryAnnouncement = computed(() => {
    const notice = this.health.recoveryNotice();
    return notice
      ? this.t('status.recovered', {
          capability: this.t(
            `status.capability.${capabilityStatusCopy(notice.fact).capability}`,
          ),
        })
      : '';
  });

  shellDisplayed(compact: Signal<boolean>): void {
    this.banner.shellDisplayed(compact);
  }

  shellLeft(): void {
    this.banner.shellLeft();
  }

  releaseLateBanners(): void {
    this.banner.releaseLateBanners();
  }

  settleBanner(
    want: Signal<boolean>,
    urgent?: Signal<boolean>,
  ): Signal<boolean> {
    return this.banner.settleBanner(want, urgent);
  }

  dismissEncryption(): void {
    this.banner.dismissEncryption();
  }

  show(): void {
    this.copied.set(false);
    this.visibility.show();
  }

  close(): void {
    this.visibility.close();
  }

  dismiss(entry: CapabilityStatusEntry): void {
    if (entry.problem.severity === 'blocking') return;
    this.dismissed.update((dismissed) => {
      const next = new Map(dismissed);
      next.set(
        entry.problem.reference,
        occurrenceSignature(entry.problem, entry.recovery),
      );
      return next;
    });
  }

  /** Dismiss every non-blocking problem shown now. */
  dismissLimited(): void {
    for (const entry of this.visibleEntries()) this.dismiss(entry);
  }

  dismissSignInAgain(): void {
    this.banner.dismissSignInAgain();
  }

  dismissSlidingSyncLost(userId: string): void {
    this.banner.dismissSlidingSyncLost(userId);
  }

  retry(entry: CapabilityStatusEntry): void {
    this.health.recover(entry.problem).pipe(take(2)).subscribe();
  }

  supportDetails(): string {
    const state = this.runtime.state();
    const stage =
      state.phase === 'starting' ||
      state.phase === 'blocked' ||
      state.phase === 'waiting-for-session'
        ? 'startup'
        : 'session';
    const attempt = 'attempt' in state ? state.attempt : 0;
    return JSON.stringify(
      {
        generatedBy: 'Trinity System status',
        diagnostics: this.health.diagnostics(
          stage,
          attempt,
          this.build.version,
          platformKind(),
        ),
      },
      null,
      2,
    );
  }

  copySupportDetails(): void {
    const details = this.supportDetails();
    if (!navigator.clipboard) return;
    void navigator.clipboard
      .writeText(details)
      .then(() => this.copied.set(true));
  }

  private entry(problem: ApplicationCapabilityHealth): CapabilityStatusEntry {
    const scope = this.health.presentationScope(problem);
    const identity = scope ? this.identities.identityOf(scope.accountId) : null;
    const copy = capabilityStatusCopy(problem);
    return {
      problem,
      group: copy.capability,
      copy: {
        capability: this.t(`status.capability.${copy.capability}`),
        heading: this.t(copy.heading),
        condition: this.t(copy.condition),
        consequence: this.t(copy.consequence),
        fallback: this.t(copy.fallback),
        recovery: this.t(copy.recovery),
      },
      account: identity
        ? {
            id: identity.userId,
            name: identity.displayName,
            avatarMxc: identity.avatarMxc,
            initial: identity.displayName.trim().charAt(0).toUpperCase() || '?',
          }
        : null,
      recovery:
        this.health.recoveries().get(problem.reference)?.outcome ?? null,
    };
  }
}

function occurrenceSignature(
  problem: ApplicationCapabilityHealth,
  recovery: CapabilityRecoveryOutcome | null,
): string {
  const recoveryEscalation =
    recovery?.kind === 'failure' ||
    recovery?.kind === 'partial' ||
    recovery?.kind === 'timeout' ||
    recovery?.kind === 'uncertain'
      ? recovery.kind
      : 'settled';
  return `${problem.occurrence}:${problem.severity}:${recoveryEscalation}`;
}

function platformKind(): 'web' | 'ios' | 'android' | 'desktop' {
  if (isElectronRenderer()) return 'desktop';
  if (isInstalledNativePlatform()) return isNativeIos() ? 'ios' : 'android';
  return 'web';
}

function orderOf(group: CapabilityGroup): number {
  return CAPABILITY_GROUPS.indexOf(group);
}
