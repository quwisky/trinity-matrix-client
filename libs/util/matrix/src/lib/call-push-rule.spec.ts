import type { IPushRules } from 'matrix-js-sdk';
import { describe, expect, it } from 'vitest';
import { callsNotify } from './call-push-rule';

const master = (enabled: boolean) => ({
  override: [{ rule_id: '.m.rule.master', enabled, actions: [] }],
});
const call = (enabled: boolean, actions: unknown[] = ['notify']) => ({
  underride: [{ rule_id: '.m.rule.call', enabled, actions }],
});

describe('callsNotify', () => {
  it.each([
    ['no rules', undefined, true],
    ['an empty ruleset', {}, true],
    ['calls on', call(true), true],
    ['calls off', call(false), false],
    ['calls on without an action', call(true, []), false],
    ['everything off, calls on', { ...master(true), ...call(true) }, false],
    ['everything on, calls on', { ...master(false), ...call(true) }, true],
  ])('with %s', (_rules, global, expected) => {
    const rules = global && ({ global } as unknown as IPushRules);

    expect(callsNotify(rules)).toBe(expected);
  });
});
