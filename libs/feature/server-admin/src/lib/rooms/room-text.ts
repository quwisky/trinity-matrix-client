import type {
  AdminRoom,
  AdminRoomSummary,
} from '@trinity/data-access/server-admin';
import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';

/** The join rules in the `serverAdmin.room.access` texts. */
const KNOWN_ACCESS = new Set([
  'public',
  'invite',
  'knock',
  'restricted',
  'knock_restricted',
]);

/** The room's name, or its address or ID when it has none. */
export function roomLabel({
  name,
  alias,
  roomId,
}: Pick<AdminRoomSummary, 'name' | 'alias' | 'roomId'>): string {
  return name ?? alias ?? roomId;
}

/** Who can join; null when the server doesn't say, or gives a rule Trinity doesn't know. */
export function roomAccess(
  text: MatrixRequestFailureTranslate,
  { joinRule }: AdminRoom,
): string | null {
  return joinRule !== null && KNOWN_ACCESS.has(joinRule)
    ? text(`serverAdmin.room.access.${joinRule}`)
    : null;
}

export function roomEncryption(
  text: MatrixRequestFailureTranslate,
  { encrypted }: AdminRoom,
): string {
  return text(`serverAdmin.room.${encrypted ? 'encrypted' : 'notEncrypted'}`);
}
