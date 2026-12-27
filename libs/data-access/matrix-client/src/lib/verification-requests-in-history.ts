import {
  EventType,
  MsgType,
  RelationType,
  RoomEvent,
  type EventTimeline,
  type IRoomTimelineData,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';

/** How old a request the crypto machine still takes, by the spec. It checks this again itself. */
const MAX_REQUEST_AGE_MS = 10 * 60 * 1000;

/** What the SDK's crypto offers its sync loop and the exported `CryptoApi` type leaves out. */
interface LiveEventSink {
  onLiveEventFromSync(event: MatrixEvent): Promise<void>;
}

/**
 * Hands the crypto machine a verification request that arrives as older history. The SDK passes
 * on only events from sync, and a homeserver may leave out of the join's sync what was sent
 * between the invite and the join, such as the request a new direct chat was made for.
 * Returns the call that stops listening.
 */
export function passOnRequestsInHistory(client: MatrixClient): () => void {
  const onTimeline = (
    event: MatrixEvent,
    room: Room | undefined,
    toStartOfTimeline: boolean | undefined,
    _removed: boolean,
    data: IRoomTimelineData,
  ): void => {
    if (
      !toStartOfTimeline ||
      data.timeline !== room?.getLiveTimeline() ||
      !isOpenRequest(event, data.timeline, client.getUserId())
    ) {
      return;
    }
    const crypto = client.getCrypto() as Partial<LiveEventSink> | undefined;
    crypto?.onLiveEventFromSync?.(event).catch((error: unknown) => {
      console.warn("Couldn't read a verification request.", error);
    });
  };
  client.on(RoomEvent.Timeline, onTimeline);
  return () => client.off(RoomEvent.Timeline, onTimeline);
}

/**
 * Whether `event` asks `userId` to verify and nothing in the timeline answers or replaces it.
 * History is added newest first, so what followed the request is already there.
 */
function isOpenRequest(
  event: MatrixEvent,
  timeline: EventTimeline,
  userId: string | null,
): boolean {
  const sender = event.getSender();
  if (
    !isVerificationRequest(event) ||
    event.getContent()['to'] !== userId ||
    sender === userId ||
    Date.now() - event.getTs() > MAX_REQUEST_AGE_MS
  ) {
    return false;
  }
  return !timeline.getEvents().some((other) => {
    if (other === event) return false;
    // The machine cancels both when two requests are open with one person, whoever sent them.
    if (isVerificationRequest(other)) {
      return (
        other.getSender() === sender ||
        (other.getSender() === userId && other.getContent()['to'] === sender)
      );
    }
    // Read off the wire, so an encrypted answer counts without its key.
    const relation = other.getRelation();
    return (
      relation?.rel_type === RelationType.Reference &&
      relation.event_id === event.getId() &&
      (other.getSender() === sender || other.getSender() === userId)
    );
  });
}

function isVerificationRequest(event: MatrixEvent): boolean {
  return (
    event.getType() === EventType.RoomMessage &&
    event.getContent().msgtype === MsgType.KeyVerificationRequest
  );
}
