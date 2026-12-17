import { TestBed } from '@angular/core/testing';
import {
  ClientEvent,
  FeatureSupport,
  SlidingSyncEvent,
  SyncState,
  createClient,
  type MatrixClient,
  type SyncStateData,
} from 'matrix-js-sdk';
import { SlidingSync, SlidingSyncState } from 'matrix-js-sdk/lib/sliding-sync';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeatureFlagsService } from '@trinity/platform-native';
import { slidingSyncSnapshotDbName } from '@trinity/util/matrix';
import { SLIDING_SYNC_FEATURE } from './sliding-sync';
import {
  SNAPSHOT_SCHEMA_VERSION,
  type SnapshotMeta,
} from './sliding-sync-snapshot';
import type { SlidingSyncSnapshot } from './sliding-sync-snapshot-store';
import { SlidingSyncStart } from './sliding-sync-start';
import {
  SESSION,
  SESSION_B,
  fakeClient,
  setup,
  startAccount,
} from './matrix-client.spec-harness';

const snapshotOpen = vi.hoisted(() => vi.fn());

vi.mock('matrix-js-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('matrix-js-sdk')>()),
  createClient: vi.fn(),
  IndexedDBStore: class {
    startup = vi.fn().mockResolvedValue(undefined);
    destroy = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('@trinity/util/matrix', async (importOriginal) => {
  const { of: rxOf } = await import('rxjs');
  return {
    ...(await importOriginal<typeof import('@trinity/util/matrix')>()),
    preloadCryptoWasm: () => rxOf(undefined),
  };
});

vi.mock('./sliding-sync-snapshot-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sliding-sync-snapshot-store')>()),
  SlidingSyncSnapshotStore: { open: snapshotOpen },
}));

const ADVERTISED = {
  versions: [],
  unstable_features: { [SLIDING_SYNC_FEATURE]: true },
};

function meta(overrides: Partial<SnapshotMeta> = {}): SnapshotMeta {
  return {
    version: SNAPSHOT_SCHEMA_VERSION,
    homeserver: SESSION.baseUrl,
    pos: 'p1',
    rangeEnd: 119,
    toDeviceSince: 't1',
    supportsSlidingSync: true,
    confirmedAt: 1,
    ...overrides,
  };
}

function savedSnapshot(
  snapshotMeta: SnapshotMeta | null = meta(),
): SlidingSyncSnapshot {
  return {
    meta: snapshotMeta,
    rooms: snapshotMeta
      ? [
          {
            roomId: '!a:hs',
            fields: { name: 'A' },
            requiredState: [],
            chunks: [],
            accountData: {},
          },
        ]
      : [],
    globalAccountData: [],
    starts: [],
  };
}

function fakeStore(snapshot: SlidingSyncSnapshot = savedSnapshot()) {
  return {
    read: vi.fn().mockResolvedValue(snapshot),
    readStarts: vi.fn().mockResolvedValue(snapshot.starts),
    write: vi.fn(),
    putStart: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
    clearSnapshot: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
  };
}

/** A minimal IDBFactory that records deletes and reports each as a success. */
function fakeIndexedDb(deleted: string[]) {
  return {
    deleteDatabase(name: string) {
      deleted.push(name);
      const request: { onsuccess: (() => void) | null } = { onsuccess: null };
      setTimeout(() => request.onsuccess?.(), 0);
      return request as unknown as IDBOpenDBRequest;
    },
  };
}

const never = () => new Promise<never>(() => undefined);

function start(flagged: boolean, versions: () => Promise<unknown>) {
  const client = fakeClient();
  client.getVersions.mockImplementation(versions);
  const ctx = setup(client);
  TestBed.inject(FeatureFlagsService).setSlidingSync(flagged);
  return { client, ...ctx };
}

const onSyncOf = (client: ReturnType<typeof fakeClient>) =>
  client.on.mock.calls.find(
    (c: unknown[]) => c[0] === ClientEvent.Sync,
  )?.[1] as (
    state: SyncState,
    previous: SyncState | null,
    data?: Partial<SyncStateData>,
  ) => void;

describe('MatrixClientService sliding sync snapshot', () => {
  beforeEach(() => {
    vi.mocked(createClient).mockReset();
    snapshotOpen.mockReset();
    vi.stubGlobal('indexedDB', fakeIndexedDb([]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('flag off never opens the snapshot', async () => {
    const { svc, client } = start(false, async () => ADVERTISED);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(snapshotOpen).not.toHaveBeenCalled();
    expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
      'slidingSync',
    );
    expect(svc.all()[0].syncStart).toBeNull();
    expect(svc.all()[0].snapshotStore).toBeNull();
  });

  it('remembered support starts sliding without waiting for /versions', async () => {
    snapshotOpen.mockResolvedValue(fakeStore());
    const { svc, client } = start(true, never);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(client.startClient).toHaveBeenCalledWith(
      expect.objectContaining({ slidingSync: expect.any(SlidingSync) }),
    );
  });

  it('a resumed start hands the saved pos and rooms to sliding sync', async () => {
    const store = fakeStore();
    snapshotOpen.mockResolvedValue(store);
    const resume = vi.spyOn(SlidingSync.prototype, 'resume');
    const { svc, client } = start(true, never);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(resume).toHaveBeenCalledOnce();
    const [state] = resume.mock.calls[0];
    expect(state.pos).toBe('p1');
    expect(state.toDeviceSince).toBe('t1');
    expect(Object.keys(state.rooms)).toEqual(['!a:hs']);
    expect(resume.mock.invocationCallOrder[0]).toBeLessThan(
      client.startClient.mock.invocationCallOrder[0],
    );
    const sliding = svc.slidingSyncFor(SESSION.userId)!;
    expect(sliding.getListParams('all_rooms')?.ranges).toEqual([[0, 119]]);
    expect(svc.all()[0].syncStart).toMatchObject({
      mode: 'sliding-resumed',
    });

    // Keeps saving each response.
    sliding.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, {
      pos: 'p2',
      lists: {},
      rooms: {},
      extensions: {},
    });
    expect(store.write).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ pos: 'p2', rangeEnd: 119 }),
      }),
    );
  });

  it('a replay the SDK gives up on clears the snapshot and counts as fresh', async () => {
    const store = fakeStore();
    snapshotOpen.mockResolvedValue(store);
    const { svc } = start(true, never);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    const sliding = svc.slidingSyncFor(SESSION.userId)!;

    // What the patched SDK does when the saved rooms fail to replay: resume without `pos`.
    sliding.resume({ toDeviceSince: 't1', rooms: {}, extensions: {} });
    sliding.emit(
      SlidingSyncEvent.Lifecycle,
      SlidingSyncState.RequestFinished,
      null,
    );

    expect(store.clearSnapshot).toHaveBeenCalled();
    expect(svc.all()[0].syncStart).toMatchObject({ mode: 'sliding-fresh' });
  });

  it('hands the saved thread support to resume', async () => {
    const threadSupport = {
      threads: FeatureSupport.Stable,
      list: FeatureSupport.Experimental,
      fwdPagination: FeatureSupport.None,
    };
    snapshotOpen.mockResolvedValue(
      fakeStore(savedSnapshot(meta({ threadSupport }))),
    );
    const resume = vi.spyOn(SlidingSync.prototype, 'resume');
    const { svc } = start(true, never);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(resume.mock.calls[0][0].threadSupport).toEqual(threadSupport);
  });

  it('saved rooms that cannot be replayed start a fresh connection and drop the snapshot', async () => {
    const broken = savedSnapshot();
    const store = fakeStore({
      ...broken,
      rooms: [{ ...broken.rooms[0], chunks: undefined as never }],
    });
    snapshotOpen.mockResolvedValue(store);
    const resume = vi.spyOn(SlidingSync.prototype, 'resume');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { svc, client } = start(true, never);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(client.startClient).toHaveBeenCalledWith(
      expect.objectContaining({ slidingSync: expect.any(SlidingSync) }),
    );
    expect(resume).toHaveBeenCalledWith({
      pos: undefined,
      toDeviceSince: 't1',
      rooms: {},
      extensions: {},
    });
    expect(warn).toHaveBeenCalledOnce();
    expect(store.clearSnapshot).toHaveBeenCalled();
    expect(svc.all()[0].syncStart).toMatchObject({ mode: 'sliding-fresh' });

    // The fresh connection is saved without the broken room.
    svc
      .slidingSyncFor(SESSION.userId)!
      .emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, {
        pos: 'p2',
        lists: {},
        rooms: {},
        extensions: {},
      });
    expect(store.write).toHaveBeenCalledWith(
      expect.objectContaining({
        meta: expect.objectContaining({ pos: 'p2', toDeviceSince: 't1' }),
        rooms: [],
      }),
    );
  });

  it('the background check clearing support clears the snapshot', async () => {
    const store = fakeStore();
    snapshotOpen.mockResolvedValue(store);
    const { svc, client } = start(true, async () => ({ versions: [] }));

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    await vi.waitFor(() => expect(store.clearSnapshot).toHaveBeenCalled());
    expect(svc.clientFor(SESSION.userId)).toBe(client);
    const sliding = svc.slidingSyncFor(SESSION.userId)!;
    expect(sliding).toBeInstanceOf(SlidingSync);
    // The writer stopped: a later response saves nothing.
    sliding.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, {
      pos: 'p2',
      lists: {},
      rooms: {},
      extensions: {},
    });
    expect(store.write).not.toHaveBeenCalled();
  });

  it('a different homeserver in the snapshot waits for /versions', async () => {
    snapshotOpen.mockResolvedValue(
      fakeStore(savedSnapshot(meta({ homeserver: 'https://old.example' }))),
    );
    const { svc, client } = start(true, async () => ({ versions: [] }));

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
      'slidingSync',
    );
    expect(svc.all()[0].syncStart).toMatchObject({ mode: 'classic' });
  });

  it('no remembered support and an unreadable /versions starts classic', async () => {
    const store = fakeStore(savedSnapshot(null));
    snapshotOpen.mockResolvedValue(store);
    const { svc, client } = start(true, async () => {
      throw new Error('offline');
    });

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(client.startClient.mock.calls[0][0]).not.toHaveProperty(
      'slidingSync',
    );
    const [account] = svc.all();
    expect(account.syncStart).toMatchObject({
      mode: 'classic',
      fromSnapshot: false,
    });
    expect(account.syncStart?.startedAt).toEqual(expect.any(Number));
    // Kept for the start records.
    expect(account.snapshotStore).toBe(store);
    expect(store.clearSnapshot).not.toHaveBeenCalled();
  });

  it('a snapshot that fails to open starts fresh', async () => {
    snapshotOpen.mockRejectedValue(new Error('deleting is blocked'));
    const resume = vi.spyOn(SlidingSync.prototype, 'resume');
    const { svc, client } = start(true, async () => ADVERTISED);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(client.startClient).toHaveBeenCalledWith(
      expect.objectContaining({ slidingSync: expect.any(SlidingSync) }),
    );
    expect(resume).not.toHaveBeenCalled();
    const [account] = svc.all();
    expect(account.snapshotStore).toBeNull();
    expect(account.syncStart).toMatchObject({ mode: 'sliding-fresh' });
    expect(
      svc.slidingSyncFor(SESSION.userId)?.getListParams('all_rooms')?.ranges,
    ).toEqual([[0, 19]]);
  });

  it('a snapshot that fails to read starts fresh, closes it and deletes it', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
    const store = fakeStore();
    store.read.mockRejectedValue(new Error('read failed'));
    snapshotOpen.mockResolvedValue(store);
    const { svc } = start(true, async () => ADVERTISED);

    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(store.close).toHaveBeenCalled();
    expect(deleted).toEqual([slidingSyncSnapshotDbName(SESSION.userId)]);
    expect(svc.all()[0].snapshotStore).toBeNull();
    expect(svc.all()[0].syncStart).toMatchObject({ mode: 'sliding-fresh' });
  });

  it('a cached PREPARED does not mark the server synced', async () => {
    snapshotOpen.mockResolvedValue(fakeStore());
    const { svc, client } = start(true, never);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    const onSync = onSyncOf(client);

    onSync(SyncState.Prepared, null, { fromCache: true });
    await Promise.resolve();

    expect(svc.serverSynced(SESSION.userId)).toBe(false);
    expect(svc.roomsPrepared(SESSION.userId)).toBe(true);
    expect(svc.catchingUp()).toBe(true);
    expect(svc.all()[0].syncStart?.fromSnapshot).toBe(true);

    // Offline, the push-rule fetch then fails: the saved rooms stay on screen.
    onSync(SyncState.Error, SyncState.Prepared);
    await Promise.resolve();
    expect(svc.roomsPrepared(SESSION.userId)).toBe(true);
    expect(svc.catchingUp()).toBe(true);
    expect(svc.serverSynced(SESSION.userId)).toBe(false);
  });

  it('removing an account deletes only its snapshot database', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
    const storeA = fakeStore();
    const storeB = fakeStore(
      savedSnapshot(meta({ homeserver: SESSION_B.baseUrl })),
    );
    snapshotOpen.mockImplementation(async (_idb: unknown, userId: string) =>
      userId === SESSION.userId ? storeA : storeB,
    );
    const a = fakeClient();
    const b = fakeClient(SESSION_B.baseUrl);
    for (const client of [a, b]) client.getVersions.mockImplementation(never);
    const { svc } = setup(a, b);
    TestBed.inject(FeatureFlagsService).setSlidingSync(true);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await firstValueFrom(startAccount(svc, SESSION_B));

    await firstValueFrom(svc.remove(SESSION.userId));
    await vi.waitFor(() =>
      expect(deleted).toContain(slidingSyncSnapshotDbName(SESSION.userId)),
    );

    expect(deleted).not.toContain(slidingSyncSnapshotDbName(SESSION_B.userId));
    expect(storeA.close).toHaveBeenCalled();
    expect(storeB.close).not.toHaveBeenCalled();
  });

  it('wiping an account without a live client deletes its snapshot database', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', fakeIndexedDb(deleted));
    const { svc } = setup();

    await firstValueFrom(svc.remove('@ghost:hs'));

    await vi.waitFor(() =>
      expect(deleted).toContain(slidingSyncSnapshotDbName('@ghost:hs')),
    );
  });

  it('stop waits for the pending snapshot write', async () => {
    const store = fakeStore();
    let finishWrite!: () => void;
    store.flush.mockReturnValue(
      new Promise<void>((resolve) => (finishWrite = resolve)),
    );
    snapshotOpen.mockResolvedValue(store);
    const { svc } = start(true, never);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    let stopped = false;
    const stopping = firstValueFrom(svc.stop()).then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(false);
    expect(store.close).not.toHaveBeenCalled();

    finishWrite();
    await stopping;
    expect(store.close).toHaveBeenCalled();
  });

  it('records the mode and both timings of a start', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const store = fakeStore();
    snapshotOpen.mockResolvedValue(store);
    const { svc, client } = start(true, never);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    const onSync = onSyncOf(client);

    now = 1_120;
    onSync(SyncState.Prepared, null, { fromCache: true });
    now = 1_900;
    onSync(SyncState.Syncing, SyncState.Prepared);

    expect(store.putStart).toHaveBeenLastCalledWith({
      mode: 'sliding-resumed',
      startedAt: 1_000,
      fromSnapshot: true,
      msToFirstRooms: 120,
      msToFirstServerResponse: 900,
    });
  });

  it('records nothing while the flag is off', async () => {
    const { svc, client } = start(false, async () => ADVERTISED);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    onSyncOf(client)(SyncState.Syncing, SyncState.Prepared);

    expect(snapshotOpen).not.toHaveBeenCalled();
    expect(await svc.syncStarts(SESSION.userId)).toEqual([]);
  });

  it("reads an account's starts from its live store", async () => {
    const starts = [
      {
        startedAt: 1,
        mode: 'classic' as const,
        fromSnapshot: false,
        msToFirstRooms: null,
        msToFirstServerResponse: 1400,
      },
    ];
    const store = fakeStore({ ...savedSnapshot(), starts });
    snapshotOpen.mockResolvedValue(store);
    const { svc } = start(true, never);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));

    expect(await svc.syncStarts(SESSION.userId)).toEqual(starts);
    // Only the start's own read loads the rooms.
    expect(store.read).toHaveBeenCalledOnce();
    expect(await svc.syncStarts('@nobody:hs')).toEqual([]);
  });
});

describe('sliding sync dropped by the server mid-session', () => {
  beforeEach(() => {
    vi.mocked(createClient).mockReset();
    snapshotOpen.mockReset();
    vi.stubGlobal('indexedDB', fakeIndexedDb([]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function slidingStart(versions: () => Promise<unknown>) {
    snapshotOpen.mockResolvedValue(fakeStore());
    const client = fakeClient();
    client.getVersions.mockImplementation(versions);
    const onServerDropped = vi.fn();
    const sliding = new SlidingSyncStart({ onServerDropped });
    const started = firstValueFrom(
      sliding.start(client as unknown as MatrixClient, SESSION.userId),
    );
    return { client, onServerDropped, started };
  }

  it('reports a remembered server that stopped advertising sliding sync', async () => {
    const { onServerDropped, started } = slidingStart(async () => ({
      versions: [],
    }));

    await expect(started).resolves.toBeInstanceOf(SlidingSync);
    await vi.waitFor(() => expect(onServerDropped).toHaveBeenCalledOnce());
  });

  it('does not report when /versions could not be read', async () => {
    const { client, onServerDropped, started } = slidingStart(async () => {
      throw new Error('offline');
    });

    await started;
    await vi.waitFor(() => expect(client.getVersions).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onServerDropped).not.toHaveBeenCalled();
  });

  it('lists an account whose server dropped sliding sync, and forgets it when it restarts on classic sync', async () => {
    let openRestart!: (store: ReturnType<typeof fakeStore>) => void;
    snapshotOpen
      .mockResolvedValueOnce(fakeStore())
      // The background check cleared the snapshot.
      .mockReturnValueOnce(new Promise((resolve) => (openRestart = resolve)));
    const { svc, client } = start(true, async () => ({ versions: [] }));
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await vi.waitFor(() =>
      expect(svc.slidingSyncLost()).toEqual([SESSION.userId]),
    );

    const restarted = firstValueFrom(svc.restorePersisted(SESSION, 'activate'));
    await vi.waitFor(() => expect(snapshotOpen).toHaveBeenCalledTimes(2));
    // Still listed while it restarts, and it doesn't count as signed out meanwhile.
    expect(svc.slidingSyncLost()).toEqual([SESSION.userId]);
    expect(svc.restarting()).toEqual(new Set([SESSION.userId]));
    openRestart(fakeStore(savedSnapshot(null)));

    await expect(restarted).resolves.toEqual({ kind: 'ready' });
    expect(client.startClient.mock.calls[1][0]).not.toHaveProperty(
      'slidingSync',
    );
    expect(svc.slidingSyncLost()).toEqual([]);
    expect(svc.restarting().size).toBe(0);
    expect(svc.activeUserId()).toBe(SESSION.userId);
  });

  it('restarts an account whose server dropped sliding sync on classic sync without waiting for /versions', async () => {
    snapshotOpen
      .mockResolvedValueOnce(fakeStore())
      .mockResolvedValue(fakeStore(savedSnapshot(null)));
    const { svc, client } = start(true, async () => ({ versions: [] }));
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await vi.waitFor(() =>
      expect(svc.slidingSyncLost()).toEqual([SESSION.userId]),
    );
    client.getVersions.mockImplementation(never);

    await expect(
      firstValueFrom(svc.restorePersisted(SESSION, 'activate')),
    ).resolves.toEqual({ kind: 'ready' });

    expect(client.startClient.mock.calls[1][0]).not.toHaveProperty(
      'slidingSync',
    );
    expect(svc.all()[0].syncStart?.mode).toBe('classic');
    expect(svc.slidingSyncLost()).toEqual([]);
  });

  it('forgets an account whose server dropped sliding sync when its restart fails', async () => {
    snapshotOpen.mockResolvedValue(fakeStore(savedSnapshot(null)));
    snapshotOpen.mockResolvedValueOnce(fakeStore());
    const { svc, client } = start(true, async () => ({ versions: [] }));
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await vi.waitFor(() =>
      expect(svc.slidingSyncLost()).toEqual([SESSION.userId]),
    );
    client.startClient.mockRejectedValueOnce(new Error('boom'));

    await expect(
      firstValueFrom(svc.restorePersisted(SESSION, 'activate')),
    ).rejects.toThrow('boom');

    expect(svc.slidingSyncLost()).toEqual([]);
    expect(svc.restarting().size).toBe(0);
  });

  it('stops counting an account as restarting once its restart is given up', async () => {
    snapshotOpen
      .mockResolvedValueOnce(fakeStore())
      // The restart hangs.
      .mockReturnValue(new Promise(() => undefined));
    const { svc } = start(true, async () => ({ versions: [] }));
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await vi.waitFor(() =>
      expect(svc.slidingSyncLost()).toEqual([SESSION.userId]),
    );

    // As the restore policy's deadline does.
    const restart = svc.restorePersisted(SESSION, 'activate').subscribe();
    await vi.waitFor(() => expect(snapshotOpen).toHaveBeenCalledTimes(2));
    expect(svc.restarting()).toEqual(new Set([SESSION.userId]));
    restart.unsubscribe();

    expect(svc.restarting().size).toBe(0);
    expect(svc.slidingSyncLost()).toEqual([]);
  });

  it('forgets an account whose server dropped sliding sync once it is removed', async () => {
    snapshotOpen.mockResolvedValue(fakeStore());
    const { svc } = start(true, async () => ({ versions: [] }));
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await vi.waitFor(() =>
      expect(svc.slidingSyncLost()).toEqual([SESSION.userId]),
    );

    await firstValueFrom(svc.remove(SESSION.userId));

    expect(svc.slidingSyncLost()).toEqual([]);
  });

  it('tells outgoing work apart per account', async () => {
    const a = { ...fakeClient(), getCurrentUploads: () => [] };
    const b = {
      ...fakeClient(SESSION_B.baseUrl),
      getCurrentUploads: () => [{ loaded: 1, total: 2 }],
    };
    const { svc } = setup(a, b);
    await firstValueFrom(startAccount(svc, SESSION, 'replace'));
    await firstValueFrom(startAccount(svc, SESSION_B));

    expect(svc.hasOutgoingWorkFor(SESSION.userId)).toBe(false);
    expect(svc.hasOutgoingWorkFor(SESSION_B.userId)).toBe(true);
    expect(svc.hasOutgoingWorkFor('@nobody:hs')).toBe(false);
  });
});
