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

/** How long after it was written a message may still go out by itself. */
const WAITING_LIMIT_MS = 24 * 60 * 60 * 1000;

/** How far the clock may have been set back since, as its regular corrections do. */
const CLOCK_CORRECTION_MS = 5 * 60 * 1000;

/** Whether a message written at `writtenAt` may still go out by itself. */
export function isRecentSend(writtenAt: number): boolean {
  const age = Date.now() - writtenAt;
  // Further below zero the clock was changed, so the age is not known.
  return age > -CLOCK_CORRECTION_MS && age < WAITING_LIMIT_MS;
}

/** Beside the echo, not on its error: each further attempt replaces that. */
const keptEchoes = new WeakMap<MatrixEvent, string>();

/**
 * Make `echo`, kept over a restart, wait to go out by itself. The homeserver may have taken its
 * last send, so it is asked before each further one. `after` is the newest event the room had
 * when the message was written: a send that arrived is newer.
 */
export function markKeptWaiting(echo: MatrixEvent, after: string): void {
  keptEchoes.set(echo, after);
  echo.error = new ConnectionError(
    'The message was not sent before Trinity Chat restarted.',
  ) as unknown as MatrixEvent['error'];
}

/** The event given to {@link markKeptWaiting}; undefined for an echo of this run. */
export function keptAfter(echo: MatrixEvent): string | undefined {
  return keptEchoes.get(echo);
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
