import { Injectable, inject, signal } from '@angular/core';
import {
  ClientEvent,
  EventType,
  PushRuleActionName,
  PushRuleKind,
  TweakName,
  type MatrixEvent,
  RuleId,
  type IPushRule,
  type IPushRules,
  type PushRuleAction,
} from 'matrix-js-sdk';
import { Observable, defer, forkJoin, map, throwError } from 'rxjs';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { notSignedInError } from '@trinity/util/matrix';

/**
 * One account-level notification preference, mapping a labelled toggle to a predefined
 * global push rule. `invert` marks a rule whose *enabled* state means "don't notify" (the
 * master kill-switch). `aliases` lists other rule ids governing the same preference across
 * homeserver variants — see {@link PushRulesService}.
 */
export interface PushRuleToggle {
  readonly id: RuleId;
  readonly kind: PushRuleKind;
  /** The `settings` key of the toggle's label. */
  readonly labelKey: `settings.notifications.rule.${string}`;
  readonly invert?: boolean;
  readonly aliases?: readonly RuleId[];
  /** What the spec predefines for the rule; absent for one that never notifies (the master). */
  readonly actions?: readonly PushRuleAction[];
}

const { Notify } = PushRuleActionName;
const DEFAULT_SOUND = { set_tweak: TweakName.Sound, value: 'default' } as const;
const HIGHLIGHT = { set_tweak: TweakName.Highlight } as const;

/** The predefined rules surfaced in the global Notifications settings, in display order. */
const TOGGLES: readonly PushRuleToggle[] = [
  {
    id: RuleId.Master,
    kind: PushRuleKind.Override,
    labelKey: 'settings.notifications.rule.master',
    invert: true,
  },
  {
    id: RuleId.InviteToSelf,
    kind: PushRuleKind.Override,
    labelKey: 'settings.notifications.rule.invite',
    actions: [Notify, DEFAULT_SOUND],
  },
  {
    // Intentional mentions (MSC3952) replaced `.m.rule.contains_display_name` with
    // `.m.rule.is_user_mention`; servers expose one, the other, or (current Synapse) both.
    // `.m.rule.contains_user_name`, a content rule, was retired with them.
    id: RuleId.IsUserMention,
    kind: PushRuleKind.Override,
    labelKey: 'settings.notifications.rule.userMention',
    actions: [Notify, DEFAULT_SOUND, HIGHLIGHT],
    aliases: [RuleId.ContainsDisplayName, RuleId.ContainsUserName],
  },
  {
    id: RuleId.IsRoomMention,
    kind: PushRuleKind.Override,
    labelKey: 'settings.notifications.rule.roomMention',
    actions: [Notify, HIGHLIGHT],
    aliases: [RuleId.AtRoomNotification],
  },
  {
    id: RuleId.IncomingCall,
    kind: PushRuleKind.Underride,
    labelKey: 'settings.notifications.rule.call',
    actions: [Notify, { set_tweak: TweakName.Sound, value: 'ring' }],
  },
  {
    id: RuleId.DM,
    kind: PushRuleKind.Underride,
    labelKey: 'settings.notifications.rule.directMessages',
    actions: [Notify, DEFAULT_SOUND],
  },
  {
    id: RuleId.EncryptedDM,
    kind: PushRuleKind.Underride,
    labelKey: 'settings.notifications.rule.encryptedDirectMessages',
    actions: [Notify, DEFAULT_SOUND],
  },
  {
    id: RuleId.Message,
    kind: PushRuleKind.Underride,
    labelKey: 'settings.notifications.rule.roomMessages',
    actions: [Notify],
  },
  {
    id: RuleId.EncryptedMessage,
    kind: PushRuleKind.Underride,
    labelKey: 'settings.notifications.rule.encryptedRoomMessages',
    actions: [Notify],
  },
];

/** A predefined rule as it actually exists in the synced ruleset. */
interface ResolvedRule {
  readonly id: RuleId;
  readonly kind: PushRuleKind;
  readonly enabled: boolean;
  /** An enabled rule can still be silent: other clients turn one off by emptying its actions. */
  readonly notifies: boolean;
}

/**
 * Reads and toggles the account's **predefined global push rules**: the account-level
 * notification preferences that sync across devices. A sibling to
 * {@link RoomNotificationsService} (per-room overrides).
 *
 * Reads are synchronous snapshots of the cached `pushRules`, kept current by account-data
 * sync; toggles are cold Observables.
 *
 * A preference can map to more than one rule id (a toggle's `id` plus its `aliases`):
 * homeservers name some rules differently, notably the intentional-mention rules
 * (`.m.rule.is_user_mention` / `.m.rule.is_room_mention`) vs. their legacy equivalents
 * (`.m.rule.contains_display_name`, `.m.rule.contains_user_name` / `.m.rule.roomnotif`), and
 * current Synapse ships both. Reads consider every id the server defines, and a write is applied
 * to each present id (at whichever kind it lives); targeting an id the server lacks would 404.
 */
@Injectable({ providedIn: 'root' })
export class PushRulesService {
  private readonly matrix = inject(MatrixClientService);
  private readonly _revision = signal(0);
  private readonly onAccountData = (event: MatrixEvent): void => {
    if (event.getType() === EventType.PushRules) this.bumpRevision();
  };
  private readonly projection = projectFromClient({
    id: 'notifications.push-rules',
    matrix: this.matrix,
    bind: (client) => client.on(ClientEvent.AccountData, this.onAccountData),
    unbind: (client) => client.off(ClientEvent.AccountData, this.onAccountData),
    rebuild: () => this.bumpRevision(),
    reset: () => this.bumpRevision(),
  });

  /**
   * Changes whenever the active account's synced push rules may have changed: a sync, the
   * echo of a write, or an account switch. Read it to re-run {@link isOn} and keyword reads.
   */
  readonly revision = this._revision.asReadonly();

  /** The notification preferences to surface, in display order. */
  readonly toggles = TOGGLES;

  /** Track the active account's push rules for {@link revision}; pair with {@link disconnect}. */
  connect(): void {
    this.projection.connect();
  }

  disconnect(): void {
    this.projection.disconnect();
  }

  /** Whether the toggle is "on" from the user's perspective (accounting for `invert`). */
  isOn(toggle: PushRuleToggle): boolean {
    const rules = this.resolveRules(toggle);
    return toggle.invert
      ? !rules.some((rule) => rule.enabled)
      : rules.some((rule) => rule.enabled && rule.notifies);
  }

  /** Apply a toggle's on/off state to its push rule(s). Cold — runs on subscribe. */
  setOn(toggle: PushRuleToggle, on: boolean): Observable<void> {
    const enabled = toggle.invert ? !on : on;
    return defer(() => {
      if (!this.matrix.isInitialized) {
        return throwError(() => notSignedInError());
      }
      const present = this.resolveRules(toggle);
      // Fall back to the canonical id/kind only if the server exposes none of them.
      const targets: ReadonlyArray<Omit<ResolvedRule, 'enabled'>> =
        present.length > 0
          ? present
          : [{ id: toggle.id, kind: toggle.kind, notifies: true }];
      const client = this.matrix.instance;
      const writeRule = async (rule: (typeof targets)[number]) => {
        // First, so a failure between the two writes leaves the rule reading off.
        if (on && !rule.notifies && toggle.actions) {
          await client.setPushRuleActions('global', rule.kind, rule.id, [
            ...toggle.actions,
          ]);
        }
        await client.setPushRuleEnabled('global', rule.kind, rule.id, enabled);
      };
      return forkJoin(targets.map(writeRule)).pipe(map(() => void 0));
    });
  }

  private bumpRevision(): void {
    this._revision.update((n) => n + 1);
  }

  /** Every candidate rule for the toggle that the synced ruleset actually defines. */
  private resolveRules(toggle: PushRuleToggle): ResolvedRule[] {
    if (!this.matrix.isInitialized) {
      return [];
    }
    const rules = this.matrix.instance.pushRules;
    const resolved: ResolvedRule[] = [];
    for (const id of [toggle.id, ...(toggle.aliases ?? [])]) {
      const entry = this.findRuleEntry(rules, id);
      if (entry) {
        resolved.push({
          id,
          kind: entry.kind,
          enabled: entry.rule.enabled,
          notifies: entry.rule.actions.includes(Notify),
        });
      }
    }
    return resolved;
  }

  /** Find a rule by id across the ruleset, returning it with the kind it lives under. */
  private findRuleEntry(
    rules: IPushRules | undefined,
    ruleId: RuleId,
  ): { rule: IPushRule; kind: PushRuleKind } | undefined {
    const set = rules?.global;
    if (!set) {
      return undefined;
    }
    const byKind: readonly [PushRuleKind, IPushRule[] | undefined][] = [
      [PushRuleKind.Override, set.override],
      [PushRuleKind.ContentSpecific, set.content],
      [PushRuleKind.RoomSpecific, set.room],
      [PushRuleKind.SenderSpecific, set.sender],
      [PushRuleKind.Underride, set.underride],
    ];
    for (const [kind, list] of byKind) {
      const rule = list?.find((candidate) => candidate.rule_id === ruleId);
      if (rule) {
        return { rule, kind };
      }
    }
    return undefined;
  }
}
