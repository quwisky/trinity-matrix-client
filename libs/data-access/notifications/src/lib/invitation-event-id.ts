/**
 * What a notification of an invitation carries as its event: an invitation arrives without an
 * event ID, and each host requires one.
 */
export function invitationEventId(roomId: string): string {
  return `invitation ${roomId}`;
}
