import { describe, expect, it } from 'vitest';
import {
  POLICY_ENTITY_MAX_LENGTH,
  POLICY_ENTITY_MAX_STARS,
  POLICY_GLOB_RULES_MAX_PER_LIST,
  POLICY_REASON_MAX_LENGTH,
  POLICY_RULE_EVENT_TYPES,
  createPolicyMatcher,
  isPolicyGlob,
  policyDisplayText,
  policyRuleFromContent,
  policyRuleKindOfType,
  type PolicyRule,
} from './policy-rules';

const ban = (
  kind: PolicyRule['kind'],
  entity: string,
  reason: string | null = 'spam',
): PolicyRule => ({ kind, entity, reason });

describe('policyRuleKindOfType', () => {
  it.each([
    ['m.policy.rule.user', 'user'],
    ['m.room.rule.user', 'user'],
    ['org.matrix.mjolnir.rule.user', 'user'],
    ['m.policy.rule.server', 'server'],
    ['m.room.rule.server', 'server'],
    ['org.matrix.mjolnir.rule.server', 'server'],
    ['m.policy.rule.room', 'room'],
    ['m.room.rule.room', 'room'],
    ['org.matrix.mjolnir.rule.room', 'room'],
  ])('reads %s as a %s rule', (type, kind) => {
    expect(policyRuleKindOfType(type)).toBe(kind);
  });

  it('reads any other event type as no rule', () => {
    expect(policyRuleKindOfType('m.room.member')).toBeNull();
    expect(policyRuleKindOfType('m.policy.rule.other')).toBeNull();
  });

  it('lists the spec name before the two older names', () => {
    expect(POLICY_RULE_EVENT_TYPES.user[0]).toBe('m.policy.rule.user');
  });
});

describe('policyRuleFromContent', () => {
  it('keeps the entity and reason of a ban', () => {
    expect(
      policyRuleFromContent('user', {
        entity: '@spam*:example.org',
        recommendation: 'm.ban',
        reason: 'undesirable behaviour',
      }),
    ).toEqual({
      kind: 'user',
      entity: '@spam*:example.org',
      reason: 'undesirable behaviour',
    });
  });

  it('reads the recommendation name Mjolnir used before the spec', () => {
    expect(
      policyRuleFromContent('server', {
        entity: 'evil.example',
        recommendation: 'org.matrix.mjolnir.ban',
      }),
    ).toEqual({ kind: 'server', entity: 'evil.example', reason: null });
  });

  it('reads empty content as a removed rule', () => {
    expect(policyRuleFromContent('user', {})).toBeNull();
  });

  it.each([
    'org.matrix.mjolnir.allow',
    'm.takedown',
    'org.matrix.msc3845.opinion',
    7,
  ])('ignores the recommendation %s', (recommendation) => {
    expect(
      policyRuleFromContent('user', { entity: '@a:b.c', recommendation }),
    ).toBeNull();
  });

  it('skips a rule that names its entity only by hash', () => {
    expect(
      policyRuleFromContent('user', {
        hashes: { sha256: 'abc=' },
        recommendation: 'm.ban',
      }),
    ).toBeNull();
  });

  it('skips content that is not an object or has no usable entity', () => {
    expect(policyRuleFromContent('user', null)).toBeNull();
    expect(policyRuleFromContent('user', 'm.ban')).toBeNull();
    expect(
      policyRuleFromContent('user', { entity: '', recommendation: 'm.ban' }),
    ).toBeNull();
    expect(
      policyRuleFromContent('user', { entity: 5, recommendation: 'm.ban' }),
    ).toBeNull();
  });

  it('skips an entity longer than a Matrix ID can be', () => {
    const entity = `@${'a'.repeat(POLICY_ENTITY_MAX_LENGTH)}:b.c`;
    expect(
      policyRuleFromContent('user', { entity, recommendation: 'm.ban' }),
    ).toBeNull();
  });

  it('skips an entity with more stars than the cap, and keeps one at the cap', () => {
    const stars = (count: number) => `@${'a*'.repeat(count)}:b.c`;
    expect(
      policyRuleFromContent('user', {
        entity: stars(POLICY_ENTITY_MAX_STARS),
        recommendation: 'm.ban',
      }),
    ).not.toBeNull();
    expect(
      policyRuleFromContent('user', {
        entity: stars(POLICY_ENTITY_MAX_STARS + 1),
        recommendation: 'm.ban',
      }),
    ).toBeNull();
  });

  it('tells a pattern from a literal entity', () => {
    expect(isPolicyGlob('@a*:b.c')).toBe(true);
    expect(isPolicyGlob('@a?:b.c')).toBe(true);
    expect(isPolicyGlob('@a:b.c')).toBe(false);
  });

  it('cuts a long reason and drops one that is not text', () => {
    const rule = policyRuleFromContent('user', {
      entity: '@a:b.c',
      recommendation: 'm.ban',
      reason: 'x'.repeat(5000),
    });
    expect(rule?.reason).toHaveLength(POLICY_REASON_MAX_LENGTH);
    expect(rule?.reason?.endsWith('…')).toBe(true);
    expect(
      policyRuleFromContent('user', {
        entity: '@a:b.c',
        recommendation: 'm.ban',
        reason: { html: '<b>x</b>' },
      })?.reason,
    ).toBeNull();
  });
});

describe('policyDisplayText', () => {
  it('removes bidi overrides, zero-width and control characters', () => {
    expect(policyDisplayText('spam\u202Egro.elpmaxe\u200B\u0007!', 80)).toBe(
      'spam gro.elpmaxe !',
    );
  });

  it('puts multi-line text on one line', () => {
    expect(policyDisplayText('  one\n\ntwo\tthree ', 80)).toBe('one two three');
  });

  it('reads text with nothing visible as no text', () => {
    expect(policyDisplayText('\u200B\u202E ', 80)).toBeNull();
    expect(policyDisplayText(undefined, 80)).toBeNull();
  });

  it('counts whole characters when it cuts', () => {
    expect(policyDisplayText('😀😀😀😀', 3)).toBe('😀😀…');
  });
});

describe('createPolicyMatcher', () => {
  it('finds a user named literally and says which list and why', () => {
    const matcher = createPolicyMatcher([
      { listId: '!list:x', rules: [ban('user', '@bad:evil.example', 'abuse')] },
    ]);
    expect(matcher.matchUser('@bad:evil.example')).toEqual({
      listId: '!list:x',
      kind: 'user',
      entity: '@bad:evil.example',
      reason: 'abuse',
    });
    expect(matcher.matchUser('@good:evil.example')).toBeNull();
  });

  it('matches * and ? in a user rule against the whole user ID', () => {
    const matcher = createPolicyMatcher([
      {
        listId: '!list:x',
        rules: [ban('user', '@spam*:example.org'), ban('user', '@bot?:b.c')],
      },
    ]);
    expect(matcher.matchUser('@spam:example.org')?.entity).toBe(
      '@spam*:example.org',
    );
    expect(matcher.matchUser('@spammer42:example.org')).not.toBeNull();
    expect(matcher.matchUser('@notspam:example.org')).toBeNull();
    expect(matcher.matchUser('@spam:example.org.evil')).toBeNull();
    expect(matcher.matchUser('@bot1:b.c')).not.toBeNull();
    expect(matcher.matchUser('@bot:b.c')).toBeNull();
    expect(matcher.matchUser('@bot12:b.c')).toBeNull();
  });

  it("matches a server rule against the user's server, port included", () => {
    const matcher = createPolicyMatcher([
      {
        listId: '!list:x',
        rules: [ban('server', 'evil.example'), ban('server', '*.bad.example')],
      },
    ]);
    expect(matcher.matchUser('@anyone:evil.example')?.kind).toBe('server');
    expect(matcher.matchUser('@anyone:a.bad.example')).not.toBeNull();
    expect(matcher.matchUser('@anyone:bad.example')).toBeNull();
    expect(matcher.matchUser('@anyone:evil.example:8448')).toBeNull();
    expect(matcher.matchUser('@evil.example:good.example')).toBeNull();
  });

  it('is case-sensitive', () => {
    const matcher = createPolicyMatcher([
      {
        listId: '!list:x',
        rules: [ban('user', '@Bad:b.c'), ban('server', 'evil.example')],
      },
    ]);
    expect(matcher.matchUser('@bad:b.c')).toBeNull();
    expect(matcher.matchUser('@a:EVIL.example')).toBeNull();
  });

  it('prefers a user rule to a server rule, and the first list to the next', () => {
    const matcher = createPolicyMatcher([
      { listId: '!one:x', rules: [ban('server', 'b.c', 'server')] },
      { listId: '!two:x', rules: [ban('user', '@a:b.c', 'user')] },
      { listId: '!three:x', rules: [ban('user', '@a:b.c', 'later')] },
    ]);
    expect(matcher.matchUser('@a:b.c')).toMatchObject({
      listId: '!two:x',
      reason: 'user',
    });
  });

  it('never matches a user against a room rule', () => {
    const matcher = createPolicyMatcher([
      { listId: '!list:x', rules: [ban('room', '*')] },
    ]);
    expect(matcher.matchUser('@a:b.c')).toBeNull();
  });

  it('matches nothing without rules, and nothing for a malformed user ID', () => {
    expect(createPolicyMatcher([]).matchUser('@a:b.c')).toBeNull();
    const matcher = createPolicyMatcher([
      { listId: '!list:x', rules: [ban('server', '*')] },
    ]);
    expect(matcher.matchUser('no-colon')).toBeNull();
  });

  it('gives the same answer when asked again', () => {
    const matcher = createPolicyMatcher([
      { listId: '!list:x', rules: [ban('user', '@spam*:b.c')] },
    ]);
    const first = matcher.matchUser('@spam1:b.c');
    expect(matcher.matchUser('@spam1:b.c')).toBe(first);
  });

  it('answers for thousands of members against a full list of star-heavy patterns', () => {
    // The worst list the caps let through: every pattern has the most stars allowed and
    // fails only at its end, and the literal rules fill the list up.
    const rules = Array.from({ length: 5000 }, (_, index) =>
      index < POLICY_GLOB_RULES_MAX_PER_LIST
        ? ban('user', `@*u*u*u*x${index}:b.c`)
        : ban('user', `@uuuu${index}:b.c`),
    );
    const matcher = createPolicyMatcher([{ listId: '!list:x', rules }]);
    let matches = 0;
    for (let index = 0; index < 5000; index += 1) {
      if (matcher.matchUser(`@uuuu${index}:b.c`)) matches += 1;
    }
    expect(matches).toBe(5000 - POLICY_GLOB_RULES_MAX_PER_LIST);
  });
});
