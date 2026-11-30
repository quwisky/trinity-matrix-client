import {
  Direction,
  HTTPError,
  Method,
  RelationType,
  type IEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  displayContent,
  isDisplayableMessage,
  validReplacement,
} from '@trinity/util/matrix';
import type { MessageShield } from './message-presentation';
import { unencryptedShieldFor } from './shields';

const HISTORY_PAGE_SIZE = 100;
const CONTEXT_LIMIT = 40;

export interface HistoryEvents {
  /** Quiet-mapped events, decryption attempted, newest first for Backward. */
  readonly events: readonly MatrixEvent[];
  /** Null at the end of the room in that direction. */
  readonly nextToken: string | null;
}

/** A message as search reads it, kept apart from any timeline. */
export interface HistoryRecord {
  readonly eventId: string;
  readonly sender: string;
  readonly ts: number;
  readonly body: string;
  readonly shield: MessageShield | null;
  readonly threadRootId: string | null;
}

export interface HistoryEdit {
  readonly sender: string;
  readonly ts: number;
  readonly body: string;
}

export interface HistoryPage {
  readonly records: readonly HistoryRecord[];
  /** Failed to decrypt; may decrypt later. */
  readonly pending: readonly MatrixEvent[];
  /** Edits seen in this page: target id → newest edit. */
  readonly edits: ReadonlyMap<string, HistoryEdit>;
  /** Ids of records whose body already is their bundled edit's. */
  readonly bundled: ReadonlySet<string>;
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

/** The record search keeps for `event`, read as `searchLoaded` reads a loaded message. */
export function recordOf(room: Room, event: MatrixEvent): HistoryRecord | null {
  if (
    !isDisplayableMessage(event) ||
    event.isRedacted() ||
    event.isDecryptionFailure()
  ) {
    return null;
  }
  const body = displayContent(event)['body'];
  const root = event.threadRootId;
  return {
    eventId: event.getId() ?? '',
    sender: event.getSender() ?? '',
    ts: event.getTs(),
    body: typeof body === 'string' ? body : '',
    shield: unencryptedShieldFor(room, room.hasEncryptionStateEvent())(event),
    threadRootId: root && root !== event.getId() ? root : null,
  };
}

function editOf(event: MatrixEvent): [string, HistoryEdit] | null {
  const target = event.getRelation();
  const content: unknown = event.getOriginalContent()['m.new_content'];
  const body =
    content && typeof content === 'object'
      ? (content as Record<string, unknown>)['body']
      : undefined;
  return target?.rel_type === RelationType.Replace &&
    target.event_id &&
    !event.isRedacted() &&
    typeof body === 'string'
    ? [
        target.event_id,
        { sender: event.getSender() ?? '', ts: event.getTs(), body },
      ]
    : null;
}

/** One backward `/messages` page of `room` as records, never added to the room. */
export async function readHistoryPage(
  client: MatrixClient,
  room: Room,
  fromToken: string,
): Promise<HistoryPage> {
  const { events, nextToken } = await fetchHistoryEvents(
    client,
    room.roomId,
    fromToken,
    Direction.Backward,
  );
  // The mapper returns the room's own event for an id it holds; those are searched loaded.
  const fresh = events.filter(
    (event) => !room.findEventById(event.getId() ?? ''),
  );
  // The mapper starts a bundled edit's decryption but does not wait for it.
  await Promise.all(
    fresh.map((event) => {
      const edit = event.replacingEvent();
      return edit && client.decryptEventIfNeeded(edit).catch(() => undefined);
    }),
  );
  const records: HistoryRecord[] = [];
  const pending: MatrixEvent[] = [];
  const edits = new Map<string, HistoryEdit>();
  const bundled = new Set<string>();
  for (const event of fresh) {
    if (event.isDecryptionFailure()) {
      pending.push(event);
      continue;
    }
    const edit = editOf(event);
    if (edit) {
      const known = edits.get(edit[0]);
      if (!known || known.ts < edit[1].ts) edits.set(...edit);
      continue;
    }
    const record = recordOf(room, event);
    if (!record) continue;
    records.push(record);
    if (validReplacement(event)) bundled.add(record.eventId);
  }
  return { records, pending, edits, bundled, nextToken };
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
