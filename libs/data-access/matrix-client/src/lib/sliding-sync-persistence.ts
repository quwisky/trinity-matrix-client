import {
  ClientEvent,
  EventType,
  SlidingSyncEvent,
  type IMinimalEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  SlidingSyncState,
  type MSC3575RoomData,
  type MSC3575SlidingSyncResponse,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { isConnectionReset } from './sliding-sync';
import {
  SNAPSHOT_SCHEMA_VERSION,
  mergeRoom,
  type SnapshotMeta,
  type SnapshotRoom,
} from './sliding-sync-snapshot';
import type {
  SlidingSyncSnapshot,
  SlidingSyncSnapshotStore,
} from './sliding-sync-snapshot-store';

export interface SlidingSyncPersistenceOptions {
  readonly slidingSync: SlidingSync;
  readonly client: MatrixClient;
  readonly store: Pick<SlidingSyncSnapshotStore, 'write' | 'clearSnapshot'>;
  readonly snapshot: SlidingSyncSnapshot;
  readonly homeserver: string;
  /** Whether the first request continues the saved connection. */
  readonly resumed: boolean;
  readonly listCovered: () => boolean;
  readonly rangeEnd: () => number;
  /** The SDK couldn't replay the saved rooms and opened a fresh connection instead. */
  readonly onReplayFailed?: () => void;
}

interface AccountDataExtension {
  global?: IMinimalEvent[];
  rooms?: Record<string, IMinimalEvent[]>;
}

interface ResponseExtensions {
  to_device?: { next_batch?: string };
  account_data?: AccountDataExtension;
  receipts?: { rooms?: Record<string, IMinimalEvent> };
}

/** Whether the user's own latest membership in `room` is `leave` or `ban`; a later timeline event wins. */
function hasLeft(room: MSC3575RoomData, userId: string | null): boolean {
  const own = [...(room.required_state ?? []), ...(room.timeline ?? [])].filter(
    (event) =>
      event.type === EventType.RoomMember &&
      'state_key' in event &&
      event.state_key === userId,
  );
  const membership = own.at(-1)?.content?.['membership'];
  return membership === 'leave' || membership === 'ban';
}

/**
 * Whether `data` can start a saved room: an `initial` room, or one sent with its create event,
 * which a server sends only along with the room's whole required state.
 */
function describesWholeRoom(data: MSC3575RoomData | undefined): boolean {
  return (
    data?.initial === true ||
    (data?.required_state ?? []).some(
      (event) => event.type === EventType.RoomCreate,
    )
  );
}

/**
 * Saves every processed response as one snapshot delta; drops rooms the user left and, on a
 * fresh connection, rooms it never sent.
 */
export function persistSlidingSync(options: SlidingSyncPersistenceOptions): {
  stop(): void;
} {
  const { slidingSync, client, store, snapshot, homeserver } = options;
  const rooms = new Map<string, SnapshotRoom>(
    snapshot.rooms.map((room) => [room.roomId, room]),
  );
  let toDeviceSince = snapshot.meta?.toDeviceSince ?? null;
  let fresh = !options.resumed;
  const sent = new Set<string>();
  let stopped = false;
  let replayChecked = !options.resumed;
  // After a failed replay the saved rooms are no merge base; each is rebuilt from what the server sends.
  let discarded = false;
  const rebuilt = new Set<string>();

  const onLifecycle = (
    state: SlidingSyncState,
    resp: MSC3575SlidingSyncResponse | null,
    err?: Error,
  ): void => {
    if (stopped) return;
    if (!replayChecked) checkReplay();
    if (state === SlidingSyncState.RequestFinished) {
      if (isConnectionReset(err)) {
        fresh = true;
        sent.clear();
      }
      return;
    }
    if (state !== SlidingSyncState.Complete || !resp) return;
    saveResponse(resp);
  };

  function checkReplay(): void {
    replayChecked = true;
    // The SDK drops `pos` when the saved rooms fail to replay; their data can't be trusted either.
    if (slidingSync.getResumeState()?.pos !== undefined) return;
    discarded = true;
    fresh = true;
    store.clearSnapshot().catch(() => undefined);
    options.onReplayFailed?.();
  }

  function saveResponse(resp: MSC3575SlidingSyncResponse): void {
    const extensions = resp.extensions as ResponseExtensions;
    toDeviceSince = extensions.to_device?.next_batch ?? toDeviceSince;
    const left = dropLeftRooms(resp);
    const changed = mergeTouchedRooms(resp, extensions, left);
    const pruned = fresh ? pruneUnsentRooms(resp, changed) : [];
    store.write({
      meta: currentMeta(resp.pos),
      rooms: [...changed.values()],
      removedRoomIds: [...left, ...pruned],
      globalAccountData: extensions.account_data?.global ?? [],
    });
  }

  /** Forgets the saved rooms the user left; the room list already hides them. Returns their ids. */
  function dropLeftRooms(resp: MSC3575SlidingSyncResponse): Set<string> {
    const userId = client.getUserId();
    const left = new Set(
      Object.keys(resp.rooms).filter((roomId) =>
        hasLeft(resp.rooms[roomId], userId),
      ),
    );
    for (const roomId of left) rooms.delete(roomId);
    return left;
  }

  /** Merges every room the response or its extensions mention, except `left`; returns them by id. */
  function mergeTouchedRooms(
    resp: MSC3575SlidingSyncResponse,
    extensions: ResponseExtensions,
    left: Set<string>,
  ): Map<string, SnapshotRoom> {
    const accountData = extensions.account_data;
    const receipts = extensions.receipts?.rooms ?? {};
    const changed = new Map<string, SnapshotRoom>();
    const touched = new Set([
      ...Object.keys(resp.rooms),
      ...Object.keys(accountData?.rooms ?? {}),
      ...Object.keys(receipts),
    ]);
    for (const roomId of touched) {
      if (left.has(roomId)) continue;
      const prev =
        discarded && !rebuilt.has(roomId) ? undefined : rooms.get(roomId);
      const data = resp.rooms[roomId];
      // Saved without its name or encryption state, the room would replay as a stub.
      if (!prev && !describesWholeRoom(data)) continue;
      if (discarded) rebuilt.add(roomId);
      const room = mergeRoom(prev, roomId, data, {
        accountData: accountData?.rooms?.[roomId],
        receipt: receipts[roomId],
      });
      rooms.set(roomId, room);
      changed.set(roomId, room);
    }
    return changed;
  }

  /**
   * On a fresh connection, collects the rooms it sent; once the list is covered, drops every
   * saved room it never sent, from the snapshot and the client. Returns the dropped ids.
   */
  function pruneUnsentRooms(
    resp: MSC3575SlidingSyncResponse,
    changed: Map<string, SnapshotRoom>,
  ): string[] {
    for (const roomId of Object.keys(resp.rooms)) sent.add(roomId);
    if (!options.listCovered()) return [];
    const removedRoomIds = [...rooms.keys()].filter(
      (roomId) => !sent.has(roomId),
    );
    for (const roomId of removedRoomIds) {
      rooms.delete(roomId);
      changed.delete(roomId);
      client.store.removeRoom(roomId);
      client.emit(ClientEvent.DeleteRoom, roomId);
    }
    fresh = false;
    sent.clear();
    return removedRoomIds;
  }

  function currentMeta(pos: string): SnapshotMeta {
    // Until `startClient` sets the client's own answer, keep the saved one.
    const threadSupport =
      client.serverThreadSupport ?? snapshot.meta?.threadSupport;
    return {
      version: SNAPSHOT_SCHEMA_VERSION,
      homeserver,
      pos,
      rangeEnd: options.rangeEnd(),
      toDeviceSince,
      supportsSlidingSync: true,
      confirmedAt: Date.now(),
      ...(threadSupport && { threadSupport }),
    };
  }

  slidingSync.on(SlidingSyncEvent.Lifecycle, onLifecycle);
  return {
    stop() {
      stopped = true;
      slidingSync.off(SlidingSyncEvent.Lifecycle, onLifecycle);
    },
  };
}
