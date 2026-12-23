import { parseMatrixLink, roomVia } from '@trinity/util/matrix';

/**
 * The account data Mjolnir and Draupnir keep their watched lists in, so this client and a
 * bot signed in as the same account watch the same lists. Its content is
 * `{ references: string[] }`, each entry a `matrix.to` link to a policy room.
 */
export const WATCHED_POLICY_LISTS_EVENT = 'org.matrix.mjolnir.watched_lists';

/** Lists read from the account data; further entries are kept but not watched. */
export const WATCHED_POLICY_LISTS_MAX = 20;

/** A room named by something the user typed or by a stored reference. */
export interface PolicyListAddress {
  readonly roomIdOrAlias: string;
  readonly via: readonly string[];
}

/**
 * The room an address names: a room ID, an alias, or a `matrix.to` or `matrix:` link to a
 * room. Null for anything else.
 */
export function policyListAddress(input: string): PolicyListAddress | null {
  const text = input.trim();
  if (/^[!#][^\s:]+(:\S+)?$/.test(text)) {
    return { roomIdOrAlias: text, via: [] };
  }
  const target = parseMatrixLink(text);
  return target?.kind === 'room'
    ? { roomIdOrAlias: target.roomIdOrAlias, via: target.via ?? [] }
    : null;
}

/** The `references` of the account data content; an entry that is not a string is dropped. */
export function watchedReferences(content: unknown): string[] {
  const references =
    typeof content === 'object' && content !== null
      ? (content as { references?: unknown }).references
      : undefined;
  return Array.isArray(references)
    ? references.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** The room ID a reference names, or null for an alias or anything that is not a room link. */
export function roomIdOfReference(reference: string): string | null {
  const roomIdOrAlias = policyListAddress(reference)?.roomIdOrAlias;
  return roomIdOrAlias?.startsWith('!') ? roomIdOrAlias : null;
}

/**
 * The reference stored for a room. The ID stays unencoded, as the bots write it: their
 * parser does not decode a percent-encoded one.
 */
export function referenceForRoom(
  roomId: string,
  via: readonly string[],
): string {
  const servers = via.length > 0 ? via : roomVia(roomId);
  const query = servers.map((server) => `via=${server}`).join('&');
  return `https://matrix.to/#/${roomId}${query ? `?${query}` : ''}`;
}

/**
 * The account data content with `roomId` watched or not. Keys this client does not know and
 * entries it cannot read are written back as they were.
 */
export function withRoomWatched(
  content: unknown,
  roomId: string,
  watched: { readonly via: readonly string[] } | null,
): Record<string, unknown> {
  const known: Record<string, unknown> =
    typeof content === 'object' && content !== null ? { ...content } : {};
  const entries: unknown[] = Array.isArray(known['references'])
    ? known['references']
    : [];
  const namesRoom = (entry: unknown): boolean =>
    typeof entry === 'string' && roomIdOfReference(entry) === roomId;
  if (watched === null) {
    return {
      ...known,
      references: entries.filter((entry) => !namesRoom(entry)),
    };
  }
  return entries.some(namesRoom)
    ? { ...known, references: entries }
    : {
        ...known,
        references: [...entries, referenceForRoom(roomId, watched.via)],
      };
}
