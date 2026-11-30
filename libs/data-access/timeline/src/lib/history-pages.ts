import {
  HTTPError,
  Method,
  type Direction,
  type IEvent,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';

const HISTORY_PAGE_SIZE = 100;
const CONTEXT_LIMIT = 40;

export interface HistoryEvents {
  /** Quiet-mapped events, decryption attempted, newest first for Backward. */
  readonly events: readonly MatrixEvent[];
  /** Null at the end of the room in that direction. */
  readonly nextToken: string | null;
}

export interface ContextEvents {
  readonly target: MatrixEvent;
  readonly before: readonly MatrixEvent[];
  readonly after: readonly MatrixEvent[];
  readonly startToken: string | null;
  readonly endToken: string | null;
}

export type ContextFailure = 'not-found' | 'forbidden' | 'failed';

interface ContextResponse {
  event?: Partial<IEvent>;
  events_before?: Partial<IEvent>[];
  events_after?: Partial<IEvent>[];
  start?: string;
  end?: string;
}

/** Maps without re-emitting and decrypts; a failed decryption stays in the result. */
async function mapAndDecrypt(
  client: MatrixClient,
  raw: readonly Partial<IEvent>[],
): Promise<MatrixEvent[]> {
  const mapper = client.getEventMapper({ preventReEmit: true });
  const events = raw.map((event) => mapper(event));
  await Promise.all(
    events.map((event) =>
      client.decryptEventIfNeeded(event).catch(() => undefined),
    ),
  );
  return events;
}

export async function fetchHistoryEvents(
  client: MatrixClient,
  roomId: string,
  fromToken: string,
  direction: Direction,
  limit = HISTORY_PAGE_SIZE,
): Promise<HistoryEvents> {
  const response = await client.createMessagesRequest(
    roomId,
    fromToken,
    limit,
    direction,
  );
  const events = await mapAndDecrypt(client, response.chunk);
  const end = response.end;
  const exhausted = events.length === 0 || !end || end === fromToken;
  return { events, nextToken: exhausted ? null : end };
}

function failureFor(error: unknown): ContextFailure {
  if (error instanceof HTTPError) {
    if (error.httpStatus === 404) return 'not-found';
    if (error.httpStatus === 403) return 'forbidden';
  }
  return 'failed';
}

export async function fetchContextEvents(
  client: MatrixClient,
  roomId: string,
  eventId: string,
  limit = CONTEXT_LIMIT,
): Promise<ContextEvents | ContextFailure> {
  // No public SDK call fetches /context without adding to a room timeline.
  const path = `/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(eventId)}`;
  let response: ContextResponse;
  try {
    response = await client.http.authedRequest<ContextResponse>(
      Method.Get,
      path,
      { limit },
    );
  } catch (error) {
    return failureFor(error);
  }
  if (!response.event) return 'failed';
  const [target] = await mapAndDecrypt(client, [response.event]);
  const before = await mapAndDecrypt(client, response.events_before ?? []);
  const after = await mapAndDecrypt(client, response.events_after ?? []);
  return {
    target,
    // The server lists events_before newest first.
    before: before.reverse(),
    after,
    startToken: response.start ?? null,
    endToken: response.end ?? null,
  };
}
