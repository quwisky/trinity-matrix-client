import {
  ConditionKind,
  PushRuleActionName,
  PushRuleKind,
  type IPushRule,
  type MatrixClient,
} from 'matrix-js-sdk';

/**
 * Per-room notification level:
 * - `all` — notify for every message (the default; no enabled room mute rules).
 * - `mentions` — only mentions/keywords notify (a room-kind no-notify rule; the override
 *   highlight rules still fire).
 * - `mute` — nothing notifies, mentions included (an override no-notify rule on the room,
 *   which is evaluated ahead of the highlight rules).
 */
export type RoomNotifyMode = 'all' | 'mentions' | 'mute';

export interface RoomRuleSnapshot {
  room?: IPushRule;
  override?: IPushRule;
}

export function modeForClient(
  client: MatrixClient,
  roomId: string,
): RoomNotifyMode {
  if (overrideMuteRule(client, roomId)) {
    return 'mute';
  }
  const roomRule = client.getRoomPushRule('global', roomId);
  if (roomRule?.enabled && isStandardRoomMute(roomRule)) {
    return 'mentions';
  }
  return 'all';
}

export async function writeMode(
  client: MatrixClient,
  roomId: string,
  mode: RoomNotifyMode,
): Promise<void> {
  switch (mode) {
    case 'all':
      await disableOverrideMute(client, roomId);
      await disableRoomMute(client, roomId);
      break;
    case 'mentions':
      await disableOverrideMute(client, roomId);
      // A room-kind no-notify rule — override highlight rules still notify.
      await addRoomMute(client, roomId);
      break;
    case 'mute':
      // Disable rather than delete so rollback cannot lose the rule's priority.
      await disableRoomMute(client, roomId);
      await addOverrideMute(client, roomId);
      break;
  }
}

export function snapshotRules(
  client: MatrixClient,
  roomId: string,
): RoomRuleSnapshot {
  return {
    room: cloneRule(ruleFor(client, PushRuleKind.RoomSpecific, roomId)),
    override: cloneRule(ruleFor(client, PushRuleKind.Override, roomId)),
  };
}

function cloneRule(rule: IPushRule | undefined): IPushRule | undefined {
  return rule ? structuredClone(rule) : undefined;
}

function ruleFor(
  client: MatrixClient,
  kind: PushRuleKind.RoomSpecific | PushRuleKind.Override,
  roomId: string,
): IPushRule | undefined {
  return client.pushRules?.global?.[kind]?.find(
    (rule) => rule.rule_id === roomId,
  );
}

export function assertRulesAreWritable(
  client: MatrixClient,
  roomId: string,
): void {
  const roomRule = ruleFor(client, PushRuleKind.RoomSpecific, roomId);
  const overrideRule = ruleFor(client, PushRuleKind.Override, roomId);
  if (
    (roomRule && !isStandardRoomMute(roomRule)) ||
    (overrideRule && !isStandardOverrideMute(overrideRule, roomId))
  ) {
    throw new Error(
      'This room has a custom notification rule that Trinity Chat will not overwrite.',
    );
  }
}

function isStandardRoomMute(rule: IPushRule): boolean {
  return (
    !rule.default &&
    hasNoNotifyActions(rule) &&
    !rule.conditions?.length &&
    rule.pattern === undefined
  );
}

function isStandardOverrideMute(rule: IPushRule, roomId: string): boolean {
  const [condition] = rule.conditions ?? [];
  return (
    !rule.default &&
    hasNoNotifyActions(rule) &&
    rule.conditions?.length === 1 &&
    condition?.kind === ConditionKind.EventMatch &&
    condition.key === 'room_id' &&
    condition.pattern === roomId &&
    rule.pattern === undefined
  );
}

/**
 * Matrix v1.7 removed `dont_notify` and `coalesce` as active actions. A rule suppresses
 * notifications when no effective action remains, so current clients write `[]` while
 * older clients may retain either deprecated string. Tweaks and `notify` remain custom
 * and must not be claimed by this service.
 */
function hasNoNotifyActions(rule: IPushRule): boolean {
  return rule.actions.every(
    (action) =>
      action === PushRuleActionName.DontNotify ||
      action === PushRuleActionName.Coalesce,
  );
}

export async function restoreRules(
  client: MatrixClient,
  roomId: string,
  previous: RoomRuleSnapshot,
  written: RoomRuleSnapshot,
): Promise<void> {
  const rules = [
    {
      kind: PushRuleKind.RoomSpecific,
      previous: previous.room,
      written: written.room,
    },
    {
      kind: PushRuleKind.Override,
      previous: previous.override,
      written: written.override,
    },
  ] as const;
  const conflicts = rules.filter(
    ({ kind, previous: before, written: after }) => {
      const current = ruleFor(client, kind, roomId);
      return !rulesEqual(current, before) && !rulesEqual(current, after);
    },
  );
  const owned = rules.filter(({ kind, previous: before, written: after }) => {
    const current = ruleFor(client, kind, roomId);
    return !rulesEqual(current, before) && rulesEqual(current, after);
  });
  const results = await Promise.allSettled(
    owned.map(({ kind, previous: before }) =>
      restoreRule(client, kind, roomId, before),
    ),
  );

  if (
    conflicts.length > 0 ||
    results.some((result) => result.status === 'rejected')
  ) {
    throw new Error(
      'A newer notification-rule change was preserved instead of being overwritten.',
    );
  }
}

async function restoreRule(
  client: MatrixClient,
  kind: PushRuleKind.RoomSpecific | PushRuleKind.Override,
  roomId: string,
  snapshot: IPushRule | undefined,
): Promise<void> {
  const current = ruleFor(client, kind, roomId);
  if (!snapshot) {
    if (current) {
      await client.deletePushRule('global', kind, roomId);
    }
    return;
  }

  const bodyReplaced = !current || !ruleBodiesEqual(current, snapshot);
  if (bodyReplaced) {
    await client.addPushRule('global', kind, roomId, {
      actions: structuredClone(snapshot.actions),
      ...(snapshot.conditions
        ? { conditions: structuredClone(snapshot.conditions) }
        : {}),
      ...(snapshot.pattern !== undefined ? { pattern: snapshot.pattern } : {}),
    });
  }
  if (bodyReplaced || current.enabled !== snapshot.enabled) {
    await client.setPushRuleEnabled('global', kind, roomId, snapshot.enabled);
  }
}

export function rulesForMode(
  previous: RoomRuleSnapshot,
  roomId: string,
  mode: RoomNotifyMode,
): RoomRuleSnapshot {
  const withEnabled = (
    rule: IPushRule | undefined,
    enabled: boolean,
  ): IPushRule | undefined =>
    rule ? { ...structuredClone(rule), enabled } : undefined;
  const roomRule = (): IPushRule =>
    previous.room
      ? { ...structuredClone(previous.room), enabled: true }
      : {
          rule_id: roomId,
          enabled: true,
          default: false,
          actions: [],
        };
  const overrideRule = (): IPushRule =>
    previous.override
      ? { ...structuredClone(previous.override), enabled: true }
      : {
          rule_id: roomId,
          enabled: true,
          default: false,
          actions: [],
          conditions: [
            {
              kind: ConditionKind.EventMatch,
              key: 'room_id',
              pattern: roomId,
            },
          ],
        };

  switch (mode) {
    case 'all':
      return {
        room: withEnabled(previous.room, false),
        override: withEnabled(previous.override, false),
      };
    case 'mentions':
      return {
        room: roomRule(),
        override: withEnabled(previous.override, false),
      };
    case 'mute':
      return {
        room: withEnabled(previous.room, false),
        override: overrideRule(),
      };
  }
}

export function rulesMatchSnapshot(
  client: MatrixClient,
  roomId: string,
  snapshot: RoomRuleSnapshot,
): boolean {
  return (
    rulesEqual(
      ruleFor(client, PushRuleKind.RoomSpecific, roomId),
      snapshot.room,
    ) &&
    rulesEqual(
      ruleFor(client, PushRuleKind.Override, roomId),
      snapshot.override,
    )
  );
}

function rulesEqual(
  actual: IPushRule | undefined,
  expected: IPushRule | undefined,
): boolean {
  if (!actual || !expected) {
    return actual === expected;
  }
  return (
    actual.rule_id === expected.rule_id &&
    actual.default === expected.default &&
    actual.enabled === expected.enabled &&
    ruleBodiesEqual(actual, expected)
  );
}

function ruleBodiesEqual(left: IPushRule, right: IPushRule): boolean {
  return (
    JSON.stringify(left.actions) === JSON.stringify(right.actions) &&
    JSON.stringify(left.conditions) === JSON.stringify(right.conditions) &&
    left.pattern === right.pattern
  );
}

/** The enabled standard no-notify override keyed by this room id, if any. */
function overrideMuteRule(
  client: MatrixClient,
  roomId: string,
): IPushRule | undefined {
  const rule = ruleFor(client, PushRuleKind.Override, roomId);
  return rule?.enabled && isStandardOverrideMute(rule, roomId)
    ? rule
    : undefined;
}

async function addOverrideMute(
  client: MatrixClient,
  roomId: string,
): Promise<void> {
  const existing = ruleFor(client, PushRuleKind.Override, roomId);
  if (existing?.enabled && isStandardOverrideMute(existing, roomId)) {
    return;
  }
  if (existing && isStandardOverrideMute(existing, roomId)) {
    await client.setPushRuleEnabled(
      'global',
      PushRuleKind.Override,
      roomId,
      true,
    );
    return;
  }
  await client.addPushRule('global', PushRuleKind.Override, roomId, {
    actions: [],
    conditions: [
      { kind: ConditionKind.EventMatch, key: 'room_id', pattern: roomId },
    ],
  });
}

async function disableOverrideMute(
  client: MatrixClient,
  roomId: string,
): Promise<void> {
  if (overrideMuteRule(client, roomId)) {
    await client.setPushRuleEnabled(
      'global',
      PushRuleKind.Override,
      roomId,
      false,
    );
  }
}

async function addRoomMute(
  client: MatrixClient,
  roomId: string,
): Promise<void> {
  const existing = ruleFor(client, PushRuleKind.RoomSpecific, roomId);
  if (existing?.enabled && isStandardRoomMute(existing)) {
    return;
  }
  if (existing && isStandardRoomMute(existing)) {
    await client.setPushRuleEnabled(
      'global',
      PushRuleKind.RoomSpecific,
      roomId,
      true,
    );
    return;
  }
  await client.addPushRule('global', PushRuleKind.RoomSpecific, roomId, {
    actions: [],
  });
}

async function disableRoomMute(
  client: MatrixClient,
  roomId: string,
): Promise<void> {
  const existing = ruleFor(client, PushRuleKind.RoomSpecific, roomId);
  if (existing?.enabled && isStandardRoomMute(existing)) {
    await client.setPushRuleEnabled(
      'global',
      PushRuleKind.RoomSpecific,
      roomId,
      false,
    );
  }
}
