import { deleteDatabase } from '@trinity/platform-native';
import { slidingSyncSnapshotDbName } from '@trinity/util/matrix';
import {
  SyncState,
  type MatrixClient,
  type SyncStateData,
} from 'matrix-js-sdk';
import type {
  MSC3575RoomData,
  SlidingSync,
} from 'matrix-js-sdk/lib/sliding-sync';
import { Observable, from, map, of, switchMap, type Subscription } from 'rxjs';
import { serverAdvertises } from './server-support';
import { followImagePackRooms } from './image-pack-rooms';
import { refreshKeyRecipients } from './key-recipient-refresh';
import { SLIDING_SYNC_FEATURE, createSlidingSync } from './sliding-sync';
import { persistSlidingSync } from './sliding-sync-persistence';
import {
  replayExtensions,
  replayRooms,
  type SnapshotMeta,
} from './sliding-sync-snapshot';
import {
  SlidingSyncSnapshotStore,
  type SlidingSyncSnapshot,
  type SyncMode,
} from './sliding-sync-snapshot-store';

/** How a start on the sliding-sync flag went, for its timing record. */
export interface SyncStart {
  /** `sliding-resumed` turns `sliding-fresh` when the SDK can't replay the saved rooms. */
  mode: SyncMode;
  readonly startedAt: number;
  /** Set when the saved rooms replay, which can come after the start resolves. */
  fromSnapshot: boolean;
  msToFirstRooms: number | null;
  msToFirstServerResponse: number | null;
}

/** The saved rooms and extension data in the shape the SDK replays. */
interface Replay {
  readonly rooms: Record<string, MSC3575RoomData>;
  readonly extensions: Record<string, object>;
}

interface OpenedSnapshot {
  readonly store: SlidingSyncSnapshotStore;
  readonly snapshot: SlidingSyncSnapshot;
}

/**
 * One account start on the sliding-sync flag: opens the account's snapshot, builds the
 * sliding sync (resumed from the snapshot where it can be), saves each response back and
 * records how the start went. Created per start attempt.
 */
export class SlidingSyncStart {
  private opening: Promise<OpenedSnapshot | null> | null = null;
  private store: SlidingSyncSnapshotStore | null = null;
  private record: SyncStart | null = null;
  private recordedFromSnapshot = false;
  private snapshotWrites: { stop(): void } | null = null;
  private supportCheck: Subscription | null = null;
  /** Set once a sliding sync exists: its first response holds only the first rooms. */
  private listCovered: (() => boolean) | null = null;

  constructor(
    private readonly options: {
      /** The background check found that a remembered server no longer offers sliding sync. */
      readonly onServerDropped?: () => void;
    } = {},
  ) {}

  /** Its sliding-sync snapshot database; null with the flag off or when it could not open. */
  get snapshotStore(): SlidingSyncSnapshotStore | null {
    return this.store;
  }

  /** Null with the flag off. */
  get syncStart(): SyncStart | null {
    return this.record;
  }

  /** Whether the client knows the whole room list; always true on classic sync. */
  isListCovered(): boolean {
    return this.listCovered?.() ?? true;
  }

  /**
   * The sliding sync to start the client with, or null where the server lacks it. With
   * `dropped`, the server stopped offering it this session: classic, without asking again.
   */
  start(
    client: MatrixClient,
    userId: string,
    dropped = false,
  ): Observable<SlidingSync | null> {
    const startedAt = Date.now();
    this.opening = openSnapshot(userId);
    return from(this.opening).pipe(
      switchMap((opened) => {
        this.store = opened?.store ?? null;
        const snapshot = opened?.snapshot ?? null;
        const support = dropped
          ? of(false)
          : this.serverSupport(client, snapshot?.meta ?? null);
        return support.pipe(
          map((supported) =>
            supported
              ? this.startSliding(client, snapshot, startedAt)
              : this.startClassic(startedAt),
          ),
        );
      }),
    );
  }

  /** Updates the start record from one sync transition; `fromServer` when it is a server sync. */
  recordSync(
    state: SyncState,
    data: SyncStateData | undefined,
    fromServer: boolean,
  ): void {
    const record = this.record;
    if (!record) return;
    // Classic sync's cache replay is its own store's, not the snapshot.
    if (data?.fromCache && record.mode !== 'classic') {
      record.fromSnapshot = true;
    }
    if (!this.store) return;
    const elapsed = Date.now() - record.startedAt;
    const firstRooms =
      record.msToFirstRooms === null &&
      (state === SyncState.Prepared || state === SyncState.Syncing);
    const firstServerResponse =
      record.msToFirstServerResponse === null && fromServer;
    if (firstRooms) record.msToFirstRooms = elapsed;
    if (firstServerResponse) record.msToFirstServerResponse = elapsed;
    if (
      firstRooms ||
      firstServerResponse ||
      record.fromSnapshot !== this.recordedFromSnapshot
    ) {
      this.recordedFromSnapshot = record.fromSnapshot;
      this.store.putStart({ ...record });
    }
  }

  /** Stops saving responses to {@link snapshotStore} and the background support check. */
  stopSnapshotWrites(): void {
    this.snapshotWrites?.stop();
    this.supportCheck?.unsubscribe();
  }

  /** Undoes a start that did not finish, closing its store even if it opens later. */
  discard(): void {
    this.stopSnapshotWrites();
    void this.opening?.then((opened) => opened && closeSnapshot(opened.store));
  }

  /**
   * Whether the server supports sliding sync. Remembered support answers at once and is
   * checked against `/versions` in the background.
   */
  private serverSupport(
    client: MatrixClient,
    meta: SnapshotMeta | null,
  ): Observable<boolean | null> {
    const support = serverAdvertises(client, {
      unstableFeature: SLIDING_SYNC_FEATURE,
    });
    // Rooms show at once, offline too, where the server supported sliding sync last time.
    const remembered =
      meta?.supportsSlidingSync === true && meta.homeserver === client.baseUrl;
    if (!remembered) return support;
    this.supportCheck = support.subscribe((supported) => {
      if (supported !== false) return;
      // The session keeps running; the next start waits for /versions.
      this.snapshotWrites?.stop();
      this.store?.clearSnapshot().catch(() => undefined);
      this.options.onServerDropped?.();
    });
    return of(true);
  }

  private startSliding(
    client: MatrixClient,
    snapshot: SlidingSyncSnapshot | null,
    startedAt: number,
  ): SlidingSync {
    const meta = snapshot?.meta ?? null;
    const { slidingSync, listCovered, rangeEnd } = createSlidingSync(client, {
      rangeEnd: meta?.rangeEnd,
    });
    refreshKeyRecipients(client, slidingSync);
    followImagePackRooms(client, slidingSync);
    this.listCovered = listCovered;
    let saved = snapshot;
    let pos = meta?.pos;
    if (snapshot && meta) {
      const replay = this.replay(snapshot);
      if (!replay) {
        pos = undefined;
        saved = { ...snapshot, rooms: [], globalAccountData: [] };
      }
      slidingSync.resume({
        pos,
        toDeviceSince: meta.toDeviceSince ?? null,
        rooms: replay?.rooms ?? {},
        extensions: replay?.extensions ?? {},
        threadSupport: meta.threadSupport,
      });
    }
    // Listening before startClient, so no response goes unsaved.
    if (this.store && saved) {
      this.snapshotWrites = persistSlidingSync({
        slidingSync,
        client,
        store: this.store,
        snapshot: saved,
        homeserver: client.baseUrl,
        resumed: !!pos,
        listCovered,
        rangeEnd,
        onReplayFailed: () => {
          if (this.record) this.record.mode = 'sliding-fresh';
        },
      });
    }
    this.record = newSyncStart(
      pos ? 'sliding-resumed' : 'sliding-fresh',
      startedAt,
    );
    return slidingSync;
  }

  private startClassic(startedAt: number): null {
    this.record = newSyncStart('classic', startedAt);
    return null;
  }

  /** The saved rooms for the SDK, or null when they can't be replayed; the snapshot is then cleared. */
  private replay(snapshot: SlidingSyncSnapshot): Replay | null {
    try {
      return {
        rooms: replayRooms(snapshot.rooms),
        extensions: replayExtensions(
          snapshot.rooms,
          snapshot.globalAccountData,
        ),
      };
    } catch (error) {
      console.warn(
        "Couldn't replay the saved rooms; starting a fresh sliding sync connection.",
        error,
      );
      this.store?.clearSnapshot().catch(() => undefined);
      return null;
    }
  }
}

function newSyncStart(mode: SyncMode, startedAt: number): SyncStart {
  return {
    mode,
    startedAt,
    fromSnapshot: false,
    msToFirstRooms: null,
    msToFirstServerResponse: null,
  };
}

/** The account's snapshot and its open store, or null: a broken snapshot never fails a start. */
async function openSnapshot(userId: string): Promise<OpenedSnapshot | null> {
  const idb = globalThis.indexedDB;
  if (typeof idb === 'undefined') return null;
  let store: SlidingSyncSnapshotStore | null = null;
  try {
    store = await SlidingSyncSnapshotStore.open(idb, userId);
    return { store, snapshot: await store.read() };
  } catch {
    if (store) {
      store.close();
      // Opening checks only the meta record, so an unreadable room is caught here.
      void deleteSnapshotDatabase(userId);
    }
    return null;
  }
}

/** Closes `store` once what it holds is written. */
export function closeSnapshot(store: SlidingSyncSnapshotStore): Promise<void> {
  return store
    .flush()
    .catch(() => undefined)
    .then(() => store.close());
}

export function deleteSnapshotDatabase(userId: string): Promise<unknown> {
  const idb = globalThis.indexedDB;
  return typeof idb === 'undefined'
    ? Promise.resolve()
    : deleteDatabase(idb, slidingSyncSnapshotDbName(userId)).catch(
        () => undefined,
      );
}
