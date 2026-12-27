import type {
  FeatureSupport,
  IMinimalEvent,
  IRoomEvent,
  IStateEvent,
} from 'matrix-js-sdk';
import type { MSC3575RoomData } from 'matrix-js-sdk/lib/sliding-sync';

/** Raise it when a resumed sync would lack or misplace something from older snapshots. */
export const SNAPSHOT_SCHEMA_VERSION = 3;
export const TAIL_SOFT_CAP = 50;

export interface SnapshotChunk {
  readonly prevBatch?: string;
  readonly events: readonly IRoomEvent[];
}

export interface SnapshotRoom {
  readonly roomId: string;
  /** Scalar room fields as last sent: name, avatar, heroes, is_dm, counts, bump_stamp, joined/invited counts, invite_state. */
  readonly fields: Partial<MSC3575RoomData>;
  readonly requiredState: readonly IStateEvent[];
  readonly chunks: readonly SnapshotChunk[];
  readonly receipt?: IMinimalEvent;
  readonly accountData: Readonly<Record<string, IMinimalEvent>>;
}

export interface SnapshotMeta {
  readonly version: typeof SNAPSHOT_SCHEMA_VERSION;
  readonly homeserver: string;
  readonly pos?: string;
  readonly rangeEnd: number;
  readonly toDeviceSince: string | null;
  readonly supportsSlidingSync: boolean;
  readonly confirmedAt: number;
  /** The server's thread support when saved; a start without it waits for `/versions`. */
  readonly threadSupport?: {
    readonly threads: FeatureSupport;
    readonly list: FeatureSupport;
    readonly fwdPagination: FeatureSupport;
  };
}

export interface SnapshotDelta {
  readonly meta: SnapshotMeta;
  /** Whole merged rooms that changed. */
  readonly rooms: readonly SnapshotRoom[];
  readonly removedRoomIds: readonly string[];
  /** Changed types only. */
  readonly globalAccountData: readonly IMinimalEvent[];
}

/** Response keys that describe one response, not the room. */
const TRANSIENT_KEYS = new Set([
  'required_state',
  'timeline',
  'prev_batch',
  'limited',
  'initial',
  'num_live',
  'expanded_timeline',
  'unstable_expanded_timeline',
]);

type ReceiptContent = Record<
  string,
  Record<string, Record<string, { ts?: number; thread_id?: string }>>
>;

const stateKey = (e: IStateEvent) => JSON.stringify([e.type, e.state_key]);

const isState = (e: IRoomEvent | IStateEvent): e is IStateEvent =>
  typeof (e as IStateEvent).state_key === 'string';

/** `incoming` wins over `base`; with `onlyNewer`, a state event replaces an entry only if it is not older. */
function mergeState(
  base: readonly IStateEvent[],
  incoming: readonly IStateEvent[],
  onlyNewer = false,
): IStateEvent[] {
  const byKey = new Map(base.map((e) => [stateKey(e), e]));
  for (const e of incoming) {
    const key = stateKey(e);
    const current = byKey.get(key);
    if (onlyNewer && current && current.origin_server_ts > e.origin_server_ts) {
      continue;
    }
    byKey.set(key, e);
  }
  return [...byKey.values()];
}

function mergeFields(
  prev: Partial<MSC3575RoomData>,
  data: MSC3575RoomData | undefined,
): Partial<MSC3575RoomData> {
  if (!data) return prev;
  const fields: Record<string, unknown> = { ...prev };
  // Only the newest response may keep the room an invite.
  delete fields['invite_state'];
  for (const [key, value] of Object.entries(data)) {
    if (!TRANSIENT_KEYS.has(key) && value !== undefined) fields[key] = value;
  }
  return fields as Partial<MSC3575RoomData>;
}

function stateOf(chunks: readonly SnapshotChunk[]): IStateEvent[] {
  return chunks.flatMap((c) => c.events.filter(isState));
}

function mergeTimeline(
  chunks: readonly SnapshotChunk[],
  requiredState: IStateEvent[],
  data: MSC3575RoomData,
): { chunks: SnapshotChunk[]; requiredState: IStateEvent[] } {
  const incoming = data.timeline;
  const known = new Set(chunks.flatMap((c) => c.events.map((e) => e.event_id)));
  const fresh = incoming.filter((e) => !known.has(e.event_id));
  if (fresh.length === 0) return { chunks: [...chunks], requiredState };

  const isGap = data.limited && fresh.length === incoming.length;
  if (isGap) {
    return trimToSoftCap(
      [{ prevBatch: data.prev_batch, events: incoming }],
      mergeState(requiredState, stateOf(chunks), true),
    );
  }
  return trimToSoftCap(
    addAroundKnown(chunks, incoming, fresh, known, data.prev_batch),
    requiredState,
  );
}

/** Puts unknown events before the first known one in front of `chunks`, the rest after them. */
function addAroundKnown(
  chunks: readonly SnapshotChunk[],
  incoming: readonly IRoomEvent[],
  fresh: readonly IRoomEvent[],
  known: ReadonlySet<string>,
  prevBatch: string | undefined,
): SnapshotChunk[] {
  const firstKnown = incoming.findIndex((e) => known.has(e.event_id));
  if (firstKnown === -1) return [...chunks, { prevBatch, events: fresh }];

  // Unknown events before the first known one are older history (an expanded
  // or initial timeline); prev_batch belongs to the response's oldest event.
  const older = incoming.slice(0, firstKnown);
  const newer = fresh.slice(older.length);
  const next =
    older.length > 0 ? [{ prevBatch, events: older }, ...chunks] : [...chunks];
  // No prev_batch leads back from the newer ones, so they join the chunk before them.
  const last = next[next.length - 1];
  next[next.length - 1] = { ...last, events: [...last.events, ...newer] };
  return next;
}

/** Drops the oldest chunks while the rest hold {@link TAIL_SOFT_CAP} events, keeping their state. */
function trimToSoftCap(
  chunks: SnapshotChunk[],
  requiredState: IStateEvent[],
): { chunks: SnapshotChunk[]; requiredState: IStateEvent[] } {
  let kept = 0;
  for (let i = chunks.length - 1; i > 0; i--) {
    kept += chunks[i].events.length;
    // The chunk that becomes the oldest needs a prev_batch to paginate back from.
    if (kept >= TAIL_SOFT_CAP && chunks[i].prevBatch !== undefined) {
      const dropped = stateOf(chunks.slice(0, i));
      return {
        chunks: chunks.slice(i),
        requiredState: mergeState(requiredState, dropped, true),
      };
    }
  }
  return { chunks, requiredState };
}

function mergeReceipt(
  prev: IMinimalEvent | undefined,
  incoming: IMinimalEvent | undefined,
): IMinimalEvent | undefined {
  if (!incoming) return prev;
  const content = structuredClone(prev?.content ?? {}) as ReceiptContent;
  for (const [eventId, types] of Object.entries(
    incoming.content as ReceiptContent,
  )) {
    for (const [type, users] of Object.entries(types)) {
      for (const [userId, receipt] of Object.entries(users)) {
        removeOtherReceipts(content, { eventId, type, userId, receipt });
        ((content[eventId] ??= {})[type] ??= {})[userId] = receipt;
      }
    }
  }
  for (const [eventId, types] of Object.entries(content)) {
    if (Object.keys(types).length === 0) delete content[eventId];
  }
  return { ...(prev ?? incoming), type: 'm.receipt', content };
}

/** Removes the user's receipt of the same type and thread from every other event. */
function removeOtherReceipts(
  content: ReceiptContent,
  incoming: {
    eventId: string;
    type: string;
    userId: string;
    receipt: { thread_id?: string };
  },
): void {
  const { eventId, type, userId, receipt } = incoming;
  const threadOf = (r: { thread_id?: string }) => r.thread_id ?? '';
  for (const [otherId, other] of Object.entries(content)) {
    const mine = other[type]?.[userId];
    if (otherId !== eventId && mine && threadOf(mine) === threadOf(receipt)) {
      delete other[type][userId];
      if (Object.keys(other[type]).length === 0) delete other[type];
    }
  }
}

/** Folds one response (and its extension data) for a room into the saved room. */
export function mergeRoom(
  prev: SnapshotRoom | undefined,
  roomId: string,
  data: MSC3575RoomData | undefined,
  ext: {
    accountData?: readonly IMinimalEvent[];
    receipt?: IMinimalEvent;
  },
): SnapshotRoom {
  let requiredState = mergeState(
    prev?.requiredState ?? [],
    data?.required_state ?? [],
  );
  let chunks: readonly SnapshotChunk[] = prev?.chunks ?? [];
  if (data) {
    ({ chunks, requiredState } = mergeTimeline(chunks, requiredState, data));
  }
  const accountData = { ...prev?.accountData };
  for (const event of ext.accountData ?? []) accountData[event.type] = event;

  return {
    roomId,
    fields: mergeFields(prev?.fields ?? {}, data),
    requiredState,
    chunks,
    receipt: mergeReceipt(prev?.receipt, ext.receipt),
    accountData,
  };
}

/** Room data the SDK processes as a first sight of each room; the SDK marks it `limited`. */
export function replayRooms(
  rooms: Iterable<SnapshotRoom>,
): Record<string, MSC3575RoomData> {
  const out: Record<string, MSC3575RoomData> = {};
  for (const room of rooms) {
    const prevBatch = room.chunks[0]?.prevBatch;
    out[room.roomId] = {
      ...room.fields,
      required_state: [...room.requiredState],
      timeline: room.chunks.flatMap((c) => c.events),
      ...(prevBatch === undefined ? {} : { prev_batch: prevBatch }),
      initial: true,
    } as MSC3575RoomData;
  }
  return out;
}

export function replayExtensions(
  rooms: Iterable<SnapshotRoom>,
  global: Iterable<IMinimalEvent>,
): Record<string, object> {
  const accountRooms: Record<string, IMinimalEvent[]> = {};
  const receiptRooms: Record<string, IMinimalEvent> = {};
  for (const room of rooms) {
    const events = Object.values(room.accountData);
    if (events.length > 0) accountRooms[room.roomId] = events;
    if (room.receipt) receiptRooms[room.roomId] = room.receipt;
  }
  return {
    account_data: { global: [...global], rooms: accountRooms },
    receipts: { rooms: receiptRooms },
  };
}
