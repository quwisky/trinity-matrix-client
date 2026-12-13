import {
  APPLICATION_STARTUP_PRODUCERS,
  APPLICATION_STARTUP_STAGES,
  type ApplicationStartupProducer,
  type ApplicationStartupProducerSettlement,
  type ApplicationStartupRecovery,
} from './application-runtime.models';

/** `heading` and `consequence` are `common` translation keys until the status service translates them. */
export interface StartupStatusEntry {
  readonly producer: ApplicationStartupProducer | 'runtime';
  readonly stage: string;
  readonly heading: string;
  readonly consequence: string;
}

/** The `common` key of what a blocked startup with no blocked producer means. */
export function startupBlockerConsequence(
  recovery: ApplicationStartupRecovery,
): string {
  return `status.consequence.${recovery}`;
}

/** The `common` key of a secondary recovery, which names what it does: removal, not a fresh sign-in. */
export function secondaryRecoveryLabel(
  recovery: ApplicationStartupRecovery,
): string {
  return recovery === 'reauthenticate'
    ? 'startup.removeAccount'
    : startupRecoveryLabel(recovery);
}

/** The `common` key of a recovery's button. */
export function startupRecoveryLabel(
  recovery: ApplicationStartupRecovery,
): string {
  return `startup.recovery.${recovery}`;
}

export function startupStatusEntry(
  settlement: ApplicationStartupProducerSettlement,
): StartupStatusEntry {
  const { producer, stage } = settlement;
  // The secure-connection copy is shared with the full-page notice.
  return producer === 'session-lock'
    ? {
        producer,
        stage,
        heading: 'sessionLock.unavailable.heading',
        consequence: 'sessionLock.unavailable.body',
      }
    : {
        producer,
        stage,
        heading: `status.startup.${producer}.heading`,
        consequence: `status.startup.${producer}.consequence`,
      };
}

export function startupSettlementOrder(
  a: ApplicationStartupProducerSettlement,
  b: ApplicationStartupProducerSettlement,
): number {
  return (
    APPLICATION_STARTUP_STAGES.indexOf(a.stage) -
      APPLICATION_STARTUP_STAGES.indexOf(b.stage) ||
    APPLICATION_STARTUP_PRODUCERS.indexOf(a.producer) -
      APPLICATION_STARTUP_PRODUCERS.indexOf(b.producer)
  );
}
