import {
  ClientEvent,
  SlidingSyncEvent,
  type IMinimalEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  SlidingSyncState,
  type MSC3575SlidingSyncResponse,
  type SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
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

/** Saves every processed response as one snapshot delta; prunes rooms a fresh connection never sent. */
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
      // The SDK has dropped `pos`: the server treats the next request as a new connection.
      if ((err as { httpStatus?: number } | undefined)?.httpStatus === 400) {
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
    const changed = mergeTouchedRooms(resp, extensions);
    const removedRoomIds = fresh ? pruneUnsentRooms(resp, changed) : [];
    store.write({
      meta: currentMeta(resp.pos),
      rooms: [...changed.values()],
      removedRoomIds,
      globalAccountData: extensions.account_data?.global ?? [],
    });
  }

  /** Merges every room the response or its extensions mention; returns them by id. */
  function mergeTouchedRooms(
    resp: MSC3575SlidingSyncResponse,
    extensions: ResponseExtensions,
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
      const prev =
        discarded && !rebuilt.has(roomId) ? undefined : rooms.get(roomId);
      if (discarded) rebuilt.add(roomId);
      const room = mergeRoom(prev, roomId, resp.rooms[roomId], {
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
