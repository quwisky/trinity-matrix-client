import type {
  CapabilityCondition,
  CapabilityHealthFact,
} from '@trinity/runtime/projection';

/** The capability groups of System status, in the order it lists them. */
export const CAPABILITY_GROUPS = [
  'deviceIntegration',
  'localStorage',
  'settings',
  'appearance',
  'accounts',
  'rooms',
  'encryption',
  'people',
  'notifications',
  'roomAdministration',
  'appIcon',
  'updates',
  'trinity',
] as const;

export type CapabilityGroup = (typeof CAPABILITY_GROUPS)[number];

/** `common` translation keys; `capability` names its group under `status.capability`. */
export interface CapabilityStatusCopy {
  readonly capability: CapabilityGroup;
  readonly heading: string;
  readonly condition: string;
  readonly consequence: string;
  readonly fallback: string;
  readonly recovery: string;
}

export interface ResolvedCapabilityStatusCopy extends CapabilityStatusCopy {
  readonly safeDiagnosticReason: string;
}

export const CAPABILITY_STATUS_CATALOG = {
  'accounts:restore': copy('accounts', 'accounts.restore'),
  'identity:presence': copy('people', 'identity.presence'),
  'preferences:apply-appearance': copy(
    'appearance',
    'preferences.apply-appearance',
  ),
  'preferences:hydrate-appearance': preferenceCopy('hydrate-appearance'),
  'preferences:hydrate-shell-layout': preferenceCopy('hydrate-shell-layout'),
  'preferences:hydrate-feature-flags': preferenceCopy('hydrate-feature-flags'),
  'preferences:hydrate-composer': preferenceCopy('hydrate-composer'),
  'preferences:hydrate-date-time': preferenceCopy('hydrate-date-time'),
  'preferences:hydrate-gifs': preferenceCopy('hydrate-gifs'),
  'preferences:hydrate-gestures': preferenceCopy('hydrate-gestures'),
  'preferences:hydrate-privacy': preferenceCopy('hydrate-privacy'),
  'preferences:hydrate-account-scope': preferenceCopy('hydrate-account-scope'),
  'preferences:hydrate-rail-unread': preferenceCopy('hydrate-rail-unread'),
  'preferences:hydrate-mention-inbox': preferenceCopy('hydrate-mention-inbox'),
  'preferences:hydrate-language': preferenceCopy('hydrate-language'),
  'preferences:hydrate-shortcuts': preferenceCopy('hydrate-shortcuts'),
  'preferences:hydrate-system-lines': preferenceCopy('hydrate-system-lines'),
  'room-library:hydrate-order': copy('rooms', 'room-library.hydrate-order'),
  'trust:projection': copy('encryption', 'trust.projection'),
  'notifications:room-rules': copy('notifications', 'notifications.room-rules'),
  'notifications:presentation': copy(
    'notifications',
    'notifications.presentation',
  ),
  'push:registration': copy('notifications', 'push.registration'),
  'room-administration:permissions': roomAdministrationCopy('permissions'),
  'room-administration:members': roomAdministrationCopy('members'),
  'room-administration:bans': roomAdministrationCopy('bans'),
  'badge:support': copy('appIcon', 'badge.support'),
  'updates:check': copy('updates', 'updates.check'),
  'host:contract': copy('deviceIntegration', 'host.contract'),
  'storage:persistence': copy('localStorage', 'storage.persistence'),
  'storage:space': copy('localStorage', 'storage.space'),
} as const satisfies Record<string, CapabilityStatusCopy>;

type CatalogKey = keyof typeof CAPABILITY_STATUS_CATALOG;

interface DiagnosticReasonGroups {
  readonly available?: readonly string[];
  readonly pending?: readonly string[];
  readonly expected?: readonly string[];
  readonly problem?: readonly string[];
}

const CAPABILITY_DIAGNOSTIC_REASONS = {
  'accounts:restore': reasons({
    available: ['account-restore-ready'],
    expected: ['account-restore-account-removed'],
    problem: [
      'account-reauthentication-required',
      'account-restoration-timeout',
      'account-restore-transient-network',
      'account-restore-corrupt-local-state',
      'account-restore-crypto-failure',
      'account-restore-crypto-store-key-lost',
      'account-restore-crypto-store-unavailable',
      'account-restore-secure-storage-unavailable',
      'account-restore-unexpected',
    ],
  }),
  'identity:presence': projectionReasons('presence', [
    'presence-reconciliation-failed',
    'presence-preparation-timeout',
    'presence-recovery-failed',
  ]),
  'preferences:apply-appearance': reasons({
    available: ['appearance-effect-ready'],
    problem: ['appearance-effect-ended', 'appearance-effect-unavailable'],
  }),
  'preferences:hydrate-appearance': preferenceReasons('appearance', [
    'appearance-hydration-failed',
    'appearance-preference-hydration-partial',
    'appearance-safe-baseline-unavailable',
  ]),
  'preferences:hydrate-shell-layout': preferenceReasons('shell-layout'),
  'preferences:hydrate-feature-flags': preferenceReasons('feature-flags'),
  'preferences:hydrate-composer': preferenceReasons('composer'),
  'preferences:hydrate-date-time': preferenceReasons('date-time'),
  'preferences:hydrate-gifs': preferenceReasons(
    'gifs',
    [],
    ['gifs-capability-removed'],
  ),
  'preferences:hydrate-gestures': preferenceReasons('gestures'),
  'preferences:hydrate-privacy': preferenceReasons('privacy', [
    'privacy-preference-hydration-partial',
  ]),
  'preferences:hydrate-account-scope': preferenceReasons('account-scope', [
    'account-scope-preference-hydration-partial',
  ]),
  'preferences:hydrate-rail-unread': preferenceReasons('rail-unread', [
    'rail-unread-preference-hydration-partial',
  ]),
  'preferences:hydrate-mention-inbox': preferenceReasons('mention-inbox', [
    'mention-inbox-preference-hydration-partial',
  ]),
  'preferences:hydrate-language': preferenceReasons('language', [
    'language-preference-hydration-partial',
  ]),
  'preferences:hydrate-shortcuts': preferenceReasons('shortcuts'),
  'preferences:hydrate-system-lines': preferenceReasons('system-lines'),
  'room-library:hydrate-order': reasons({
    available: ['room-order-hydration-ready'],
    expected: ['room-order-account-removed'],
    problem: [
      'room-order-hydration-degraded',
      'room-order-hydration-timeout',
      'room-order-storage-unavailable',
    ],
  }),
  'trust:projection': projectionReasons('trust', [
    'trust-reconciliation-failed',
    'trust-preparation-timeout',
  ]),
  'notifications:room-rules': projectionReasons('room-rules', [
    'room-rules-reconciliation-failed',
    'room-rules-preparation-timeout',
  ]),
  'notifications:presentation': reasons({
    available: ['notification-presentation-ready'],
    pending: ['notification-presentation-preparing'],
    expected: [
      'notification-presentation-not-demanded',
      'notification-presentation-unsupported',
      'notification-presentation-disabled',
    ],
    problem: [
      'notification-permission-undecided',
      'notification-presentation-unavailable',
      'notification-presentation-timeout',
      'notification-activation-ownership-released',
    ],
  }),
  'push:registration': reasons({
    available: ['push-registration-ready'],
    pending: ['push-registration-preparing'],
    expected: [
      'push-registration-unsupported',
      'push-registration-not-configured',
      'push-registration-no-account',
      'push-permission-disabled',
    ],
    problem: [
      'push-device-registration-failed',
      'push-pusher-registration-failed',
      'push-pusher-verification-failed',
      'push-registration-timeout',
      'push-listener-ownership-released',
    ],
  }),
  'room-administration:permissions': roomAdministrationReasons(),
  'room-administration:members': roomAdministrationReasons(),
  'room-administration:bans': roomAdministrationReasons(),
  'badge:support': reasons({
    available: ['badge-ready'],
    expected: ['badge-unsupported'],
    problem: ['badge-support-unavailable'],
  }),
  'updates:check': reasons({
    available: ['update-check-ready'],
    expected: ['updates-unsupported'],
    problem: ['update-check-failed'],
  }),
  'host:contract': reasons({
    available: ['host-contract-ready'],
    problem: ['host-protocol-mismatch'],
  }),
  'storage:persistence': reasons({
    available: ['storage-persistence-ready'],
    expected: ['storage-persistence-not-offered'],
    problem: [
      'storage-persistence-denied',
      'storage-persistence-timeout',
      'storage-persistence-unavailable',
    ],
  }),
  'storage:space': reasons({
    available: ['storage-space-ready'],
    problem: ['storage-space-low'],
  }),
} as const satisfies Record<
  CatalogKey,
  Readonly<Record<string, readonly CapabilityCondition[]>>
>;

/** Reasons whose remedy differs from the rest of their operation. */
const REASON_COPY: Readonly<Record<string, CapabilityStatusCopy>> = {
  'notification-permission-undecided': copy(
    'notifications',
    'notifications.permission',
  ),
};

const UNKNOWN_COPY = copy('trinity', 'unknown');

const UNKNOWN_SAFE_DIAGNOSTIC_REASON = 'unrecognized-capability-status';

export function capabilityStatusCopy(
  problem: Pick<
    CapabilityHealthFact,
    'capability' | 'operation' | 'condition' | 'code'
  >,
): ResolvedCapabilityStatusCopy {
  const key = `${problem.capability}:${problem.operation}` as CatalogKey;
  const copy = CAPABILITY_STATUS_CATALOG[key];
  const allowedConditions = CAPABILITY_DIAGNOSTIC_REASONS[key]?.[problem.code];
  if (!copy || !allowedConditions?.includes(problem.condition)) {
    return {
      ...UNKNOWN_COPY,
      safeDiagnosticReason: UNKNOWN_SAFE_DIAGNOSTIC_REASON,
    };
  }
  return {
    ...(REASON_COPY[problem.code] ?? copy),
    safeDiagnosticReason: problem.code,
  };
}

function reasons(
  groups: DiagnosticReasonGroups,
): Readonly<Record<string, readonly CapabilityCondition[]>> {
  return Object.fromEntries([
    ...(groups.available ?? []).map((code) => [code, ['available']] as const),
    ...(groups.pending ?? []).map(
      (code) => [code, ['initializing', 'recovering']] as const,
    ),
    ...(groups.expected ?? []).map(
      (code) =>
        [
          code,
          ['waiting-for-precondition', 'disabled', 'not-applicable'],
        ] as const,
    ),
    ...(groups.problem ?? []).map(
      (code) =>
        [code, ['waiting-for-precondition', 'degraded', 'blocked']] as const,
    ),
  ]);
}

function preferenceReasons(
  producer: string,
  extraProblems: readonly string[] = [],
  expected: readonly string[] = [],
): Readonly<Record<string, readonly CapabilityCondition[]>> {
  return reasons({
    available: [`${producer}-hydration-ready`],
    pending: [`${producer}-hydration-retrying`],
    expected,
    problem: [
      `${producer}-hydration-failed`,
      `${producer}-stored-value-invalid`,
      `${producer}-hydration-timeout`,
      ...extraProblems,
    ],
  });
}

function projectionReasons(
  prefix: string,
  problems: readonly string[],
): Readonly<Record<string, readonly CapabilityCondition[]>> {
  return reasons({
    available: [`${prefix}-ready`],
    pending: [`${prefix}-preparing`],
    expected: [`${prefix}-not-demanded`, `${prefix}-dormant`],
    problem: [...problems, `${prefix}-ownership-released`],
  });
}

function roomAdministrationReasons(): Readonly<
  Record<string, readonly CapabilityCondition[]>
> {
  return projectionReasons('room-administration', [
    'room-administration-reconciliation-failed',
    'room-administration-preparation-timeout',
  ]);
}

/** The keys of `status.catalog.<entry>` in the `common` translation file. */
function copy(
  capability: CapabilityGroup,
  entry: string,
): CapabilityStatusCopy {
  const key = `status.catalog.${entry}`;
  return {
    capability,
    heading: `${key}.heading`,
    condition: `${key}.condition`,
    consequence: `${key}.consequence`,
    fallback: `${key}.fallback`,
    recovery: `${key}.recovery`,
  };
}

function preferenceCopy(operation: string): CapabilityStatusCopy {
  return {
    ...copy('settings', `preferences.${operation}`),
    fallback: 'status.catalog.preferences.hydrate.fallback',
    recovery: 'status.catalog.preferences.hydrate.recovery',
  };
}

function roomAdministrationCopy(operation: string): CapabilityStatusCopy {
  return {
    ...copy('roomAdministration', `room-administration.${operation}`),
    consequence: 'status.catalog.room-administration.shared.consequence',
    fallback: 'status.catalog.room-administration.shared.fallback',
    recovery: 'status.catalog.room-administration.shared.recovery',
  };
}
