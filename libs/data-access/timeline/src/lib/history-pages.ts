import {
  Direction,
  HTTPError,
  Method,
  RelationType,
  type Filter,
  type IEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  spoilerHtmlOf,
  isAccountSuspended,
  isDisplayableMessage,
  isThreadReply,
  validReplacement,
} from '@trinity/util/matrix';
import { editTarget, redactionTarget } from './event-target';
import type { MessageShield } from './message-presentation';
import { checkShields, rowShieldFor } from './shields';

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
  /** Its HTML when a part of it is a spoiler, which search neither matches nor shows. */
  readonly spoilerHtml?: string;
  readonly shield: MessageShield | null;
  readonly threadRootId: string | null;
  /** The edit `body` comes from. */
  readonly editId?: string;
}

/** Edits by {@link editKey}. */
export type HistoryEdits = ReadonlyMap<string, MatrixEvent>;

export interface HistoryPage {
  readonly records: readonly HistoryRecord[];
  /** Failed to decrypt, may decrypt later; reactions are left out. */
  readonly pending: readonly MatrixEvent[];
  /** Edits seen in this page, whoever sent them. */
  readonly edits: readonly MatrixEvent[];
  /** Ids of the events that redactions in this page name. */
  readonly redactedIds: readonly string[];
  readonly nextToken: string | null;
}

export interface ContextEvents {
  readonly target: MatrixEvent;
  readonly before: readonly MatrixEvent[];
  readonly after: readonly MatrixEvent[];
  readonly startToken: string | null;
  readonly endToken: string | null;
}

export type ContextFailure = 'not-found' | 'forbidden' | 'suspended' | 'failed';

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

/** A null `fromToken` reads from the room's newest event; `filter` narrows what the server returns. */
export async function fetchHistoryEvents(
  client: MatrixClient,
  roomId: string,
  fromToken: string | null,
  direction: Direction,
  limit = HISTORY_PAGE_SIZE,
  filter?: Filter,
): Promise<HistoryEvents> {
  const response = await client.createMessagesRequest(
    roomId,
    fromToken,
    limit,
    direction,
    ...(filter ? [filter] : []),
  );
  const events = await mapAndDecrypt(client, response.chunk);
  const end = response.end;
  // A filtered chunk can be empty while older events still match.
  const exhausted =
    !end || end === fromToken || (!filter && events.length === 0);
  return { events, nextToken: exhausted ? null : end };
}

/**
 * The record search keeps for `event`, read as `searchLoaded` reads a loaded message. `edit`
 * is a later edit found apart from it; a valid bundled edit wins over it. Only an
 * encrypted room's history is scanned; build `rowShield` once for messages read together.
 */
export function recordOf(
  room: Room,
  event: MatrixEvent,
  edit?: MatrixEvent,
  rowShield = rowShieldFor(room, true),
): HistoryRecord | null {
  if (
    !isDisplayableMessage(event) ||
    event.isRedacted() ||
    event.isDecryptionFailure()
  ) {
    return null;
  }
  const replacement =
    validReplacement(event) ?? (edit && validReplacement(event, edit));
  const content = replacement
    ? (replacement.getOriginalContent()['m.new_content'] as Record<
        string,
        unknown
      >)
    : event.getOriginalContent();
  const body = content['body'];
  const spoilerHtml = spoilerHtmlOf(content);
  return {
    eventId: event.getId() ?? '',
    sender: event.getSender() ?? '',
    ts: event.getTs(),
    body: typeof body === 'string' ? body : '',
    ...(spoilerHtml !== null && { spoilerHtml }),
    shield: rowShield(event, replacement ?? event),
    threadRootId: isThreadReply(event, room)
      ? (event.threadRootId ?? null)
      : null,
    ...(replacement && { editId: replacement.getId() }),
  };
}

/** `record` once the edit it shows is deleted, until its message is read again. */
export function withoutText(record: HistoryRecord): HistoryRecord {
  return { ...record, body: '', spoilerHtml: undefined, editId: undefined };
}

/**
 * What kept edits are found by: the message and its sender. Any member can send an edit that
 * names the message, and a later one must not take the place of its sender's.
 */
export function editKey(
  messageId: string | undefined,
  sender: string | undefined,
): string {
  return `${sender} ${messageId}`;
}

/** Keeps `edit` for its target unless `edits` holds a newer one by the same sender. */
export function keepNewer(
  edits: Map<string, MatrixEvent>,
  edit: MatrixEvent,
): void {
  const target = editTarget(edit);
  if (!target) return;
  const key = editKey(target, edit.getSender());
  const known = edits.get(key);
  if (!known || known.getTs() < edit.getTs()) edits.set(key, edit);
}

export function isReaction(event: MatrixEvent): boolean {
  const relation = event.getWireContent()['m.relates_to'] as
    { rel_type?: unknown } | undefined;
  return relation?.rel_type === RelationType.Annotation;
}

/** The mapper starts a bundled edit's decryption but does not wait for it. */
export async function decryptBundledEdits(
  client: MatrixClient,
  events: readonly MatrixEvent[],
): Promise<void> {
  await Promise.all(
    events.map((event) => {
      const edit = event.replacingEvent();
      return edit && client.decryptEventIfNeeded(edit).catch(() => undefined);
    }),
  );
}

/**
 * One backward `/messages` page of `room` as records, never added to the room. `newer` are
 * edits from pages read before, applied to their originals here.
 */
export async function readHistoryPage(
  client: MatrixClient,
  room: Room,
  fromToken: string,
  newer: HistoryEdits = new Map(),
): Promise<HistoryPage> {
  const { events, nextToken } = await fetchHistoryEvents(
    client,
    room.roomId,
    fromToken,
    Direction.Backward,
  );
  await decryptBundledEdits(client, events);
  await checkShields(client, [...events, ...newer.values()]);
  const pending: MatrixEvent[] = [];
  const edits: MatrixEvent[] = [];
  const messages: MatrixEvent[] = [];
  for (const event of events) {
    if (event.isDecryptionFailure()) {
      if (!isReaction(event)) pending.push(event);
    } else if (editTarget(event)) {
      edits.push(event);
    } else {
      messages.push(event);
    }
  }
  const known = new Map(newer);
  for (const edit of edits) keepNewer(known, edit);
  const rowShield = rowShieldFor(room, true);
  const records = messages
    .map((event) =>
      recordOf(
        room,
        event,
        known.get(editKey(event.getId(), event.getSender())),
        rowShield,
      ),
    )
    .filter((record): record is HistoryRecord => record !== null);
  const redactedIds = events.flatMap((event) => redactionTarget(event) ?? []);
  return { records, pending, edits, redactedIds, nextToken };
}

function failureFor(error: unknown): ContextFailure {
  if (isAccountSuspended(error)) return 'suspended';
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
