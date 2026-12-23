import { matchesGlob } from './glob';

/** What a moderation policy rule is about. */
export type PolicyRuleKind = 'user' | 'server' | 'room';

/** A ban recommendation read from a policy room. Every text is already safe to show. */
export interface PolicyRule {
  readonly kind: PolicyRuleKind;
  /** A literal ID or server name, or a glob with `*` and `?`. */
  readonly entity: string;
  readonly reason: string | null;
}

/** One watched list's rules, as {@link createPolicyMatcher} takes them. */
export interface PolicyRuleSet {
  readonly listId: string;
  readonly rules: readonly PolicyRule[];
}

/** The rule of a watched list that names a user, directly or through their server. */
export interface PolicyMatch {
  readonly listId: string;
  readonly kind: 'user' | 'server';
  readonly entity: string;
  readonly reason: string | null;
}

/**
 * The state event types that carry rules, newest first: the spec's `m.policy.rule.*`, then
 * the two names lists used while MSC2313 was a proposal. Many lists still hold rules under
 * the older names. For one state key the newest type that has an event decides.
 */
export const POLICY_RULE_EVENT_TYPES = {
  user: [
    'm.policy.rule.user',
    'm.room.rule.user',
    'org.matrix.mjolnir.rule.user',
  ],
  server: [
    'm.policy.rule.server',
    'm.room.rule.server',
    'org.matrix.mjolnir.rule.server',
  ],
  room: [
    'm.policy.rule.room',
    'm.room.rule.room',
    'org.matrix.mjolnir.rule.room',
  ],
} as const satisfies Record<PolicyRuleKind, readonly string[]>;

/** `m.ban` and the name Mjolnir wrote before the spec had one. */
const BAN_RECOMMENDATIONS: ReadonlySet<string> = new Set([
  'm.ban',
  'org.matrix.mjolnir.ban',
]);

/** Rules read from one list; the rest of a longer list is not looked at. */
export const POLICY_RULES_MAX_PER_LIST = 5000;
/**
 * Rules with `*` or `?` read from one list. A literal rule costs one map lookup per member;
 * each of these is scanned for every member, so a list gets far fewer of them.
 */
export const POLICY_GLOB_RULES_MAX_PER_LIST = 500;
/** A Matrix ID is at most 255 bytes, so a longer entity can name nothing. */
export const POLICY_ENTITY_MAX_LENGTH = 255;
/** An entity with more `*` than this is skipped: each one multiplies the work of a mismatch. */
export const POLICY_ENTITY_MAX_STARS = 4;
export const POLICY_REASON_MAX_LENGTH = 200;
export const POLICY_LIST_NAME_MAX_LENGTH = 80;

/** Answers remembered by one matcher before it starts over. */
const MATCH_CACHE_MAX = 10_000;

/** Which kind of rule a state event type carries, or null when it is not a policy rule. */
export function policyRuleKindOfType(type: string): PolicyRuleKind | null {
  for (const kind of ['user', 'server', 'room'] as const) {
    if ((POLICY_RULE_EVENT_TYPES[kind] as readonly string[]).includes(type)) {
      return kind;
    }
  }
  return null;
}

/** Whether an entity is a pattern, not a literal ID or server name. */
export function isPolicyGlob(entity: string): boolean {
  return /[*?]/.test(entity);
}

/**
 * The rule in a policy event's content, or null when there is none to act on: empty content
 * (how a rule is removed), a recommendation other than a ban, or no usable `entity`. A rule
 * that names its entity only by hash (MSC4205) has no `entity` and is skipped: matching it
 * would need hashing every ID it is compared with.
 */
export function policyRuleFromContent(
  kind: PolicyRuleKind,
  content: unknown,
): PolicyRule | null {
  if (typeof content !== 'object' || content === null) return null;
  const { entity, recommendation, reason } = content as Record<string, unknown>;
  if (
    typeof entity !== 'string' ||
    entity.length === 0 ||
    entity.length > POLICY_ENTITY_MAX_LENGTH ||
    entity.split('*').length - 1 > POLICY_ENTITY_MAX_STARS ||
    typeof recommendation !== 'string' ||
    !BAN_RECOMMENDATIONS.has(recommendation)
  ) {
    return null;
  }
  return {
    kind,
    entity,
    reason: policyDisplayText(reason, POLICY_REASON_MAX_LENGTH),
  };
}

/**
 * Text from a policy room (a reason, the list's name) made safe to show as plain text.
 * Anyone who can write to the list chose it, so control and format characters, which
 * include bidi overrides and zero-width characters, are removed, whitespace runs become one
 * space, and the result is cut to `maxLength` characters. Null when nothing is left.
 */
export function policyDisplayText(
  value: unknown,
  maxLength: number,
): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    // Cut first, so a huge value costs no more than a short one.
    .slice(0, maxLength * 4)
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) return null;
  const characters = [...text];
  return characters.length > maxLength
    ? `${characters.slice(0, maxLength - 1).join('')}…`
    : text;
}

/** Finds the rule that names a user among the rules it was built from. */
export interface PolicyMatcher {
  /** The first matching rule: a user rule before a server rule, lists in the given order. */
  matchUser(userId: string): PolicyMatch | null;
}

interface GlobRule {
  readonly pattern: string;
  readonly match: PolicyMatch;
}

/**
 * Index the user and server rules of the watched lists for repeated lookups. Literal entities
 * go into maps, so only the rules that contain `*` or `?` are scanned per user, and each
 * user's answer is remembered: a member list asks again on every render.
 *
 * Matching is case-sensitive, as Matrix IDs are and as Mjolnir and Draupnir match.
 */
export function createPolicyMatcher(
  lists: readonly PolicyRuleSet[],
): PolicyMatcher {
  const literals = {
    user: new Map<string, PolicyMatch>(),
    server: new Map<string, PolicyMatch>(),
  };
  const globs = { user: [] as GlobRule[], server: [] as GlobRule[] };
  for (const { listId, rules } of lists) {
    for (const rule of rules) {
      if (rule.kind === 'room') continue;
      const match: PolicyMatch = {
        listId,
        kind: rule.kind,
        entity: rule.entity,
        reason: rule.reason,
      };
      if (isPolicyGlob(rule.entity)) {
        globs[rule.kind].push({ pattern: rule.entity, match });
      } else if (!literals[rule.kind].has(rule.entity)) {
        literals[rule.kind].set(rule.entity, match);
      }
    }
  }
  const isEmpty =
    literals.user.size + literals.server.size === 0 &&
    globs.user.length + globs.server.length === 0;
  const remembered = new Map<string, PolicyMatch | null>();

  const find = (userId: string): PolicyMatch | null => {
    const colon = userId.indexOf(':');
    const server = colon > 0 ? userId.slice(colon + 1) : '';
    return (
      literals.user.get(userId) ??
      globs.user.find((rule) => matchesGlob(rule.pattern, userId))?.match ??
      (server
        ? (literals.server.get(server) ??
          globs.server.find((rule) => matchesGlob(rule.pattern, server))?.match)
        : undefined) ??
      null
    );
  };

  return {
    matchUser(userId: string): PolicyMatch | null {
      if (isEmpty) return null;
      const known = remembered.get(userId);
      if (known !== undefined) return known;
      if (remembered.size >= MATCH_CACHE_MAX) remembered.clear();
      const match = find(userId);
      remembered.set(userId, match);
      return match;
    },
  };
}
