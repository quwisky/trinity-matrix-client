import { matchesGlob } from '@trinity/util/matrix';

/** The servers allowed to take part in a room (`m.room.server_acl`). */
export interface RoomServerAcl {
  /** Glob patterns of server names that may take part. */
  readonly allow: readonly string[];
  /** Glob patterns of server names that may not; a match here beats any `allow` match. */
  readonly deny: readonly string[];
  /** Whether a server named by an IP address may take part. */
  readonly allowIpLiterals: boolean;
}

/** A room's server ACL as read from state. */
export interface CurrentRoomServerAcl extends RoomServerAcl {
  /**
   * True when a list in the event is longer than {@link SERVER_ACL_MAX_ENTRIES}. The lists
   * here are then cut short, and writing them back would unblock the servers left out.
   */
  readonly truncated: boolean;
}

/** Why a server ACL change is refused. */
export type ServerAclRefusal =
  | { readonly reason: 'invalid-entry'; readonly entry: string }
  | { readonly reason: 'too-many-entries' }
  | { readonly reason: 'own-server-denied'; readonly server: string };

/** Most entries one list may hold: what is read for display and what may be written. */
export const SERVER_ACL_MAX_ENTRIES = 100;
/** Longest entry that may be written: the spec's upper bound for a DNS name. */
export const SERVER_ACL_MAX_ENTRY_LENGTH = 255;

const ALLOW_EVERY_SERVER: readonly string[] = ['*'];
const WHITESPACE_OR_CONTROL = /[\s\p{Cc}]/u;
const PORT_SUFFIX = /:\d*$/;
const IPV4_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Read a server ACL from the content of the room's `m.room.server_acl` event, or `undefined`
 * when the room has none. Follows the Matrix spec's defaults: no event allows every server;
 * in an event, a missing or malformed `allow` or `deny` is an empty list (an empty `allow`
 * denies every server) and `allow_ip_literals` is true unless it is the boolean `false`.
 */
export function serverAclFromContent(content: unknown): CurrentRoomServerAcl {
  if (content === undefined) {
    return {
      allow: ALLOW_EVERY_SERVER,
      deny: [],
      allowIpLiterals: true,
      truncated: false,
    };
  }
  const fields =
    typeof content === 'object' && content !== null
      ? (content as Record<string, unknown>)
      : {};
  const allow = patternsOf(fields['allow']);
  const deny = patternsOf(fields['deny']);
  return {
    allow: allow.slice(0, SERVER_ACL_MAX_ENTRIES),
    deny: deny.slice(0, SERVER_ACL_MAX_ENTRIES),
    allowIpLiterals: fields['allow_ip_literals'] !== false,
    truncated:
      allow.length > SERVER_ACL_MAX_ENTRIES ||
      deny.length > SERVER_ACL_MAX_ENTRIES,
  };
}

/** An entry that is not a string can never match a server name, so it is left out. */
function patternsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** The ACL as it is written: an empty `allow` would deny every server, so it becomes `*`. */
export function serverAclForWrite(acl: RoomServerAcl): RoomServerAcl {
  return {
    allow: acl.allow.length > 0 ? [...acl.allow] : ALLOW_EVERY_SERVER,
    deny: [...acl.deny],
    allowIpLiterals: acl.allowIpLiterals,
  };
}

/** The server name of a Matrix user ID (everything after the first colon), or null. */
export function serverNameOfUserId(userId: string): string | null {
  const colon = userId.indexOf(':');
  return colon >= 0 && colon < userId.length - 1
    ? userId.slice(colon + 1)
    : null;
}

/**
 * Whether `acl` keeps `serverName` out of the room, in the order the Matrix spec gives: an IP
 * literal while those are not allowed, then a `deny` match, then no `allow` match. The port is
 * not part of the comparison.
 *
 * The spec does not say whether patterns match case-sensitively and homeservers differ, so
 * this errs towards "denied": `deny` ignores case and `allow` does not.
 */
export function isServerDenied(
  acl: RoomServerAcl,
  serverName: string,
): boolean {
  const host = withoutPort(serverName);
  if (!acl.allowIpLiterals && isIpLiteral(host)) return true;
  if (
    acl.deny.some((entry) => matchesGlob(entry, host, { ignoreCase: true }))
  ) {
    return true;
  }
  return !acl.allow.some((entry) => matchesGlob(entry, host));
}

function withoutPort(serverName: string): string {
  const ipv6End = serverName.startsWith('[') ? serverName.indexOf(']') : -1;
  return ipv6End >= 0
    ? serverName.slice(0, ipv6End + 1)
    : serverName.replace(PORT_SUFFIX, '');
}

function isIpLiteral(host: string): boolean {
  return host.startsWith('[') || IPV4_LITERAL.test(host);
}

/**
 * Why `acl` must not be written by someone on `ownServer`, or null when it may be.
 * `acl` is the ACL as it would be written (see {@link serverAclForWrite}).
 */
export function serverAclRefusal(
  acl: RoomServerAcl,
  ownServer: string,
): ServerAclRefusal | null {
  if (
    acl.allow.length > SERVER_ACL_MAX_ENTRIES ||
    acl.deny.length > SERVER_ACL_MAX_ENTRIES
  ) {
    return { reason: 'too-many-entries' };
  }
  const invalid = [...acl.deny, ...acl.allow].find(
    (entry) => !isValidServerAclEntry(entry),
  );
  if (invalid !== undefined) return { reason: 'invalid-entry', entry: invalid };
  // A denied server cannot send the event that would let it back in, so this mistake could
  // not be undone from the same account.
  if (isServerDenied(acl, ownServer)) {
    return { reason: 'own-server-denied', server: ownServer };
  }
  return null;
}

/** An entry is a server name or glob without a port: the spec compares ACLs without ports. */
export function isValidServerAclEntry(entry: string): boolean {
  return (
    entry.length > 0 &&
    entry.length <= SERVER_ACL_MAX_ENTRY_LENGTH &&
    !WHITESPACE_OR_CONTROL.test(entry) &&
    (entry.endsWith(']') || !PORT_SUFFIX.test(entry))
  );
}
