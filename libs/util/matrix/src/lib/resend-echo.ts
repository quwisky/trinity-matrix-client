import type {
  ISendEventResponse,
  MatrixClient,
  MatrixEvent,
  Room,
} from 'matrix-js-sdk';

/**
 * Sends a failed local echo again, first moving it to the end of the room's live timeline. The
 * SDK resends it where it was first added, yet the server stamps it with the time of the resend,
 * so a message retried at 11:09 would sit above one sent at 11:08. `next`, the echoes to be sent
 * after it, move along, so they stay in order below it when it fails again.
 *
 * The raw timeline edit emits nothing: the re-render relies on `resendEvent`'s
 * `LocalEchoUpdated`. Only the main timeline is reordered; a thread echo resends in place.
 */
export function resendAtEnd(
  client: MatrixClient,
  event: MatrixEvent,
  room: Room,
  next: readonly MatrixEvent[] = [],
): Promise<ISendEventResponse> {
  const live = room.getLiveTimeline();
  const echoes = [event, ...next];
  const last = live.getEvents().slice(-echoes.length);
  if (echoes.some((echo, i) => echo !== last[i])) {
    for (const echo of echoes) {
      const id = echo.getId();
      if (id && live.removeEvent(id)) {
        live.addEvent(echo, { toStartOfTimeline: false, addToState: false });
      }
    }
  }
  return client.resendEvent(event, room);
}
