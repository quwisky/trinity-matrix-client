// Not in the barrel: only the content builders and slash commands build `m.mentions`.

/**
 * `@room` as a word, matching the boundary of the legacy `.m.rule.roomnotif` (`(?<=^|\W)`
 * and `(?=\W|$)`).
 *
 * Sending `m.mentions` suppresses that legacy rule, so a phrasing this misses (`@room,`,
 * `(@room)`, `**@room**`) loses its room ping entirely. A whitespace-only boundary misses them.
 */
const ROOM_MENTION = /(^|\W)@room(\W|$)/;

/**
 * A deliberate `@room` in text the sender wrote, ignoring quoted `>` lines: quoting someone
 * who wrote `@room` must not re-ping the room.
 */
export function mentionsRoom(body: string): boolean {
  return body
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .some((line) => ROOM_MENTION.test(line));
}

/**
 * The `m.mentions` block, always present even when empty.
 *
 * Its presence makes a homeserver skip the legacy body-matching push rules
 * (`.m.rule.contains_display_name`, `.m.rule.roomnotif`), which would fire on words the sender
 * merely quoted. Synapse's rule JSON still lists those rules as enabled; the exclusion lives
 * in its push evaluator. Mentions are therefore deliberate only (MSC3952).
 */
export function mentionsBlock(
  userIds: string[],
  room = false,
): Record<string, unknown> {
  const ids = [...new Set(userIds)].filter(Boolean);
  return {
    'm.mentions': {
      ...(ids.length > 0 ? { user_ids: ids } : {}),
      ...(room ? { room: true } : {}),
    },
  };
}
