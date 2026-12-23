import {
  type GuestAccess,
  HistoryVisibility,
  JoinRule,
  KNOCK_RESTRICTED,
  type RoomPermissionReasonKey,
  type RoomSettingsPermissions,
} from '@trinity/data-access/room-administration';

export interface RoomSettingsModel {
  name: string;
  topic: string;
  joinRule: JoinRule;
  historyVisibility: HistoryVisibility;
  guestAccess: GuestAccess;
}

export interface GeneralBaseline {
  readonly name: string;
  readonly topic: string;
}

export interface AccessBaseline {
  readonly joinRule: JoinRule;
  readonly historyVisibility: HistoryVisibility;
  readonly guestAccess: GuestAccess;
  readonly allowedSpaceIds: readonly string[];
}

export function deniedRoomSettings(
  reasonKey: RoomPermissionReasonKey,
): RoomSettingsPermissions {
  const denied = { available: false, reasonKey };
  return {
    name: denied,
    topic: denied,
    avatar: denied,
    joinRule: denied,
    history: denied,
    guestAccess: denied,
    serverAcl: denied,
    aliases: denied,
    upgrade: denied,
    encryption: denied,
    directory: denied,
    imagePack: denied,
    permissions: denied,
  };
}

/** A select option whose label is a message key, translated where it renders. */
export interface KeyedOption<T> {
  readonly value: T;
  readonly labelKey: string;
  readonly labelParams?: Readonly<Record<string, unknown>>;
}

export const JOIN_RULE_OPTIONS = [
  { value: JoinRule.Invite, labelKey: 'roomSettings.access.inviteOnly' },
  { value: JoinRule.Public, labelKey: 'roomSettings.access.anyoneCanJoin' },
] as const;

export type HistoryOption = KeyedOption<HistoryVisibility> & {
  readonly testId: string;
};

export const ROOM_HISTORY_OPTIONS: readonly HistoryOption[] = [
  {
    value: HistoryVisibility.Shared,
    labelKey: 'roomSettings.access.historyShared',
    testId: 'history-shared',
  },
  {
    value: HistoryVisibility.Invited,
    labelKey: 'roomSettings.access.historyInvited',
    testId: 'history-invited',
  },
  {
    value: HistoryVisibility.Joined,
    labelKey: 'roomSettings.access.historyJoined',
    testId: 'history-joined',
  },
  {
    value: HistoryVisibility.WorldReadable,
    labelKey: 'roomSettings.access.historyWorldReadable',
    testId: 'history-world_readable',
  },
];

export function sameMembers(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const set = new Set(b);
  return a.length === set.size && a.every((id) => set.has(id));
}

const OTHER_RULE_KEYS: Partial<Record<JoinRule, string>> = {
  [JoinRule.Restricted]: 'roomSettings.access.spaceMembers',
  [JoinRule.Knock]: 'roomSettings.access.anyoneCanAsk',
  [KNOCK_RESTRICTED]: 'roomSettings.access.spaceMembersOrAsk',
};

/** The option for a value the lists above do not offer. */
export function otherRuleOption(current: JoinRule): KeyedOption<JoinRule> {
  return {
    value: current,
    labelKey: OTHER_RULE_KEYS[current] ?? 'roomSettings.access.serverValue',
    labelParams: { value: current },
  };
}

export function withCurrentRule(
  options: readonly KeyedOption<JoinRule>[],
  current: JoinRule,
): readonly KeyedOption<JoinRule>[] {
  return options.some((option) => option.value === current)
    ? options
    : [...options, otherRuleOption(current)];
}

export function withCurrentHistory(
  options: readonly HistoryOption[],
  current: HistoryVisibility,
): readonly HistoryOption[] {
  return options.some((option) => option.value === current)
    ? options
    : [
        ...options,
        {
          value: current,
          labelKey: 'roomSettings.access.serverValue',
          labelParams: { value: current },
          testId: `history-${current}`,
        },
      ];
}
