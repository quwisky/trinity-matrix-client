import {
  ConnectionError,
  EventStatus,
  EventType,
  HTTPError,
  MsgType,
  RelationType,
  type MatrixEvent,
} from 'matrix-js-sdk';
import { isMatrixRequestAbortError } from './transient-errors';

/** Media echoes are left out: the media pipeline owns them. */
const RESENDABLE: ReadonlySet<unknown> = new Set([
  MsgType.Text,
  MsgType.Emote,
  MsgType.Notice,
]);

/** How long after it was written a message kept over a restart may still go out by itself. */
const KEPT_SEND_LIMIT_MS = 24 * 60 * 60 * 1000;

/** Whether a message written at `sentAt` may still go out by itself after a restart. */
export function isRecentSend(sentAt: number): boolean {
  const age = Date.now() - sentAt;
  // Below zero the clock was changed, so the age is not known.
  return age >= 0 && age < KEPT_SEND_LIMIT_MS;
}

/**
 * Why a message kept over a restart is unsent: its last send failed only for now. The homeserver
 * may still have taken that send, so it is asked before the message goes out again.
 */
export class KeptSendError extends ConnectionError {
  constructor(
    /** When the message was written, by this device's clock. */
    readonly sentAt: number,
    /** The newest event the room had then: a send that arrived is newer. */
    readonly after: string,
  ) {
    super('The message was not sent before Trinity restarted.');
  }
}

/** Not a 500, which the message itself may cause each time, nor what a server never supports. */
const isUnavailable = (status: number): boolean =>
  status > 500 && status !== 501 && status !== 505;

/**
 * Whether a send failed only for now: the homeserver could not be reached, did not answer in time,
 * was unavailable or rate-limited the send. Without the SDK's scheduler nothing retries these on
 * its own.
 */
export function isTemporarySendError(error: unknown): boolean {
  return (
    error instanceof ConnectionError ||
    isMatrixRequestAbortError(error) ||
    (error instanceof HTTPError &&
      (error.isRateLimitError() || isUnavailable(error.httpStatus ?? 0)))
  );
}

/**
 * Whether a local echo is a text, emote or notice that failed only for now
 * ({@link isTemporarySendError}), so it can go out by itself once sync is back. matrix-js-sdk never
 * resends it on its own. A send the server refused keeps the manual Retry, and a failed edit's echo is cancelled.
 */
export function isWaitingToSend(event: MatrixEvent): boolean {
  return (
    event.status === EventStatus.NOT_SENT &&
    isTemporarySendError(event.error) &&
    event.getType() === EventType.RoomMessage &&
    RESENDABLE.has(event.getContent().msgtype) &&
    !event.isRelation(RelationType.Replace)
  );
}
