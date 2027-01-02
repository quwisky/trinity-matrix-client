import type { IPushRules } from 'matrix-js-sdk';

// Only types from the SDK, so that this file doesn't pull it into the startup bundle.
const MASTER_RULE_ID = '.m.rule.master';
const CALL_RULE_ID = '.m.rule.call';

/** Whether calls may notify an account: neither "Calls" nor everything is switched off in its rules. */
export function callsNotify(rules: IPushRules | undefined): boolean {
  const master = rules?.global?.override?.find(
    (rule) => rule.rule_id === MASTER_RULE_ID,
  );
  if (master?.enabled) return false;
  const call = rules?.global?.underride?.find(
    (rule) => rule.rule_id === CALL_RULE_ID,
  );
  if (!call) return true;
  // Another app can switch calls off by emptying the actions of a rule that stays enabled.
  const actions: readonly unknown[] = call.actions;
  return call.enabled && actions.includes('notify');
}
