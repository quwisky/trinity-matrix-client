import {
  EnvironmentInjector,
  computed,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PREFERENCE_STORAGE_ADAPTER,
  PreferenceStoreService,
} from '@trinity/runtime/preferences';
import { EventType, type MatrixClient } from 'matrix-js-sdk';
import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationSearchController } from './conversation-search.service';
import type { HistoryRecord } from './history-pages';
import type { HeldScan, HistoryScan, ScanState } from './history-scan';
import { loadHistoryScan } from './load-history-scan';
import { loadScannedHistoryStore } from './load-scanned-history-store';
import type { ScannedHistoryStore } from './scanned-history.store';
import { SEARCH_MEMORY_LOCKED } from './search-memory-locked.token';
import {
  SEARCH_MEMORY_PREFERENCE,
  type SearchMemoryMode,
} from './search-memory.preference';

vi.mock('./load-history-scan', () => ({ loadHistoryScan: vi.fn() }));
vi.mock('./load-scanned-history-store', () => ({
  loadScannedHistoryStore: vi.fn(),
}));

/** Stands in for `HistoryScan`, whose reading is covered in history-scan.spec. */
class FakeScan {
  static instances: FakeScan[] = [];
  readonly state = signal<ScanState>('idle');
  readonly records = signal<readonly HistoryRecord[]>([]);
  readonly reachedTs = signal<number | null>(null);
  readonly unreadable = signal(0);
  readonly scanned = computed(() => this.records().length);
  readonly start = vi.fn(() => this.state.set('scanning'));
  readonly stop = vi.fn(() => this.state.set('stopped'));
  readonly dispose = vi.fn();
  readonly held = vi.fn((): HeldScan => ({
    records: this.records(),
    resumeToken: 't9',
    done: false,
    gaps: [],
    unreadableIds: [],
  }));

  constructor(
    readonly client: MatrixClient,
    readonly room: unknown,
    readonly seed?: HeldScan,
    readonly mayResume?: () => boolean,
  ) {
    if (seed) this.records.set(seed.records);
    FakeScan.instances.push(this);
  }
}

/** The token the mocked store loader resolves, as the real one resolves the store class. */
class FakeStoreToken {}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function record(over: Partial<HistoryRecord> & { eventId: string }) {
  return {
    sender: '@alice:hs',
    ts: 0,
    body: '',
    shield: null,
    threadRootId: null,
    ...over,
  } satisfies HistoryRecord;
}

const ME = '@me:hs';
const KEY = { accountId: ME, roomId: '!r:hs' };
const OTHER_KEY = { accountId: ME, roomId: '!other:hs' };

function room(roomId: string, encrypted = true, events: unknown[] = []) {
  const names: Record<string, string> = { '@alice:hs': 'Alice' };
  return {
    roomId,
    name: 'Room',
    hasEncryptionStateEvent: () => encrypted,
    getLiveTimeline: () => ({
      getNeighbouringTimeline: () => null,
      getEvents: () => events,
      getState: () => undefined,
    }),
    getMember: vi.fn((id: string) =>
      names[id] ? { name: names[id], getMxcAvatarUrl: () => null } : null,
    ),
  };
}

describe('ConversationSearchController older messages', () => {
  const rooms = new Map<string, ReturnType<typeof room>>();
  const search = vi.fn();
  const client = {
    getRoom: (id: string) => rooms.get(id) ?? null,
    getCrypto: () => undefined,
    search,
  } as unknown as MatrixClient;
  const locked = signal(false);
  const store = {
    take: vi.fn<ScannedHistoryStore['take']>(() => null),
    hold: vi.fn<ScannedHistoryStore['hold']>(),
  };

  function setup() {
    return TestBed.runInInjectionContext(
      () => new ConversationSearchController(),
    );
  }

  function setMode(mode: SearchMemoryMode) {
    return firstValueFrom(
      TestBed.inject(PreferenceStoreService).setPreference(
        SEARCH_MEMORY_PREFERENCE,
        INSTALLATION_PREFERENCE_CONTEXT,
        mode,
      ),
    );
  }

  function scanLoads() {
    const load = deferred<typeof HistoryScan>();
    vi.mocked(loadHistoryScan).mockReturnValueOnce(load.promise);
    return {
      resolve: () => load.resolve(FakeScan as unknown as typeof HistoryScan),
      reject: () => load.reject(new Error('chunk')),
    };
  }

  function storeLoads() {
    const load = deferred<typeof ScannedHistoryStore>();
    vi.mocked(loadScannedHistoryStore).mockReturnValueOnce(load.promise);
    return () =>
      load.resolve(FakeStoreToken as unknown as typeof ScannedHistoryStore);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    FakeScan.instances = [];
    rooms.clear();
    rooms.set(KEY.roomId, room(KEY.roomId));
    rooms.set(OTHER_KEY.roomId, room(OTHER_KEY.roomId));
    vi.mocked(loadHistoryScan).mockResolvedValue(
      FakeScan as unknown as typeof HistoryScan,
    );
    vi.mocked(loadScannedHistoryStore).mockResolvedValue(
      FakeStoreToken as unknown as typeof ScannedHistoryStore,
    );
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PREFERENCE_STORAGE_ADAPTER,
          useValue: {
            read: () => of({ kind: 'missing' }),
            write: () => of({ kind: 'completed' }),
          },
        },
        { provide: FakeStoreToken, useValue: store },
        { provide: SEARCH_MEMORY_LOCKED, useValue: locked.asReadonly() },
      ],
    });
    locked.set(false);
  });

  it('is idle with no hits before a scan exists, and loads nothing on attach', () => {
    const service = setup();
    service.attach(KEY, client);

    expect(service.searchOlder('hello')).toEqual({
      state: 'idle',
      reachedTs: null,
      scanned: 0,
      unreadable: 0,
      hits: [],
    });
    expect(loadHistoryScan).not.toHaveBeenCalled();
    expect(loadScannedHistoryStore).not.toHaveBeenCalled();
  });

  it('reads scanning while the scan loads, then reflects the scan', async () => {
    const load = scanLoads();
    const service = setup();
    service.attach(KEY, client);

    service.startOlderSearch();
    expect(service.searchOlder('x').state).toBe('scanning');
    load.resolve();
    await flush();

    const [scan] = FakeScan.instances;
    expect(scan.client).toBe(client);
    expect(scan.room).toBe(rooms.get(KEY.roomId));
    expect(scan.seed).toBeUndefined();
    expect(scan.start).toHaveBeenCalledOnce();
    scan.records.set([record({ eventId: '$1' }), record({ eventId: '$2' })]);
    scan.reachedTs.set(5);
    scan.unreadable.set(3);
    expect(service.searchOlder('x')).toMatchObject({
      state: 'scanning',
      reachedTs: 5,
      scanned: 2,
      unreadable: 3,
    });
    scan.state.set('done');
    expect(service.searchOlder('x').state).toBe('done');
  });

  it('neither matches nor shows what a spoiler hides', async () => {
    const hidden = {
      body: 'who? the butler did it',
      formatted_body: 'who? <span data-mx-spoiler>the butler did it</span>',
    };
    const target = room(KEY.roomId, true, [
      {
        getId: () => '$live',
        getType: () => EventType.RoomMessage,
        isState: () => false,
        isEncrypted: () => false,
        status: null,
        getSender: () => '@alice:hs',
        getTs: () => 1,
        getContent: () => hidden,
        getOriginalContent: () => hidden,
        isRedacted: () => false,
        replacingEvent: () => null,
        isDecryptionFailure: () => false,
        isRelation: () => false,
      },
    ]);
    rooms.set(KEY.roomId, target);
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    const [scan] = FakeScan.instances;
    scan.records.set([
      record({
        eventId: '$old',
        body: hidden.body,
        spoilerHtml: hidden.formatted_body,
      }),
    ]);

    expect(service.searchOlder('butler').hits).toEqual([]);
    expect(service.searchLoaded('butler').hits).toEqual([]);
    expect(service.searchOlder('who').hits[0].body).toBe('who? Spoiler');
    expect(service.searchLoaded('who').hits[0].body).toBe('who? Spoiler');
  });

  it('finds records by query and sender, newest first, as the loaded search builds hits', async () => {
    const long = `${'a '.repeat(80)}needle${' b'.repeat(80)}`;
    const target = room(KEY.roomId, true, [
      {
        getId: () => '$live',
        getType: () => EventType.RoomMessage,
        isState: () => false,
        isEncrypted: () => false,
        status: null,
        getSender: () => '@alice:hs',
        getTs: () => 1,
        getContent: () => ({ body: long }),
        getOriginalContent: () => ({ body: long }),
        isRedacted: () => false,
        replacingEvent: () => null,
        isDecryptionFailure: () => false,
        isRelation: () => false,
      },
    ]);
    rooms.set(KEY.roomId, target);
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    const [scan] = FakeScan.instances;
    scan.records.set([
      record({ eventId: '$old', ts: 1, body: long, threadRootId: '$root' }),
      record({ eventId: '$new', ts: 3, body: 'NEEDLE here' }),
      record({ eventId: '$bob', ts: 2, body: 'needle', sender: '@bob:hs' }),
      record({ eventId: '$miss', ts: 4, body: 'nothing' }),
    ]);

    const all = service.searchOlder('needle').hits;
    expect(all.map((hit) => hit.eventId)).toEqual(['$new', '$bob', '$old']);
    expect(all[1]).toMatchObject({ sender: '@bob:hs', senderName: '@bob:hs' });
    expect(all[2]).toMatchObject({
      senderName: 'Alice',
      roomId: KEY.roomId,
      roomName: 'Room',
      threadRootId: '$root',
      shield: null,
    });
    expect(all[2].snippet).toBe(service.searchLoaded('needle').hits[0].snippet);
    expect(service.searchLoaded('needle').hits[0].threadRootId).toBeNull();
    expect(
      service.searchOlder('needle', '@bob:hs').hits.map((hit) => hit.eventId),
    ).toEqual(['$bob']);
  });

  it('gives no hits for an empty query, and a new query asks for nothing', async () => {
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    FakeScan.instances[0].records.set([record({ eventId: '$1', body: 'hi' })]);

    expect(service.searchOlder('').hits).toEqual([]);
    expect(service.searchOlder('   ').hits).toEqual([]);
    expect(service.searchOlder('hi').hits).toHaveLength(1);
    expect(service.searchOlder('h').hits).toHaveLength(1);
    expect(loadHistoryScan).toHaveBeenCalledOnce();
    expect(FakeScan.instances).toHaveLength(1);
    expect(FakeScan.instances[0].start).toHaveBeenCalledOnce();
    expect(search).not.toHaveBeenCalled();
  });

  it('filters 10,000 records within a frame', async () => {
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    FakeScan.instances[0].records.set(
      Array.from({ length: 10_000 }, (_, i) =>
        record({
          eventId: `$${i}`,
          ts: i,
          body: `message number ${i} about ${i % 100 === 0 ? 'needle' : 'hay'}`,
          sender: i % 2 ? '@alice:hs' : '@bob:hs',
        }),
      ),
    );

    // As typed, keystroke by keystroke: the middle one stays inside a 16 ms (60 Hz) frame.
    const middleKeystroke = () =>
      ['n', 'ne', 'nee', 'need', 'needl', 'needle']
        .map((query) => {
          const started = performance.now();
          service.searchOlder(query);
          return performance.now() - started;
        })
        .sort((a, b) => a - b)[3];

    expect(service.searchOlder('needle').hits).toHaveLength(100);
    // The best of ten: other work on a busy machine only ever adds time.
    expect(
      Math.min(...Array.from({ length: 10 }, middleKeystroke)),
    ).toBeLessThan(16);
  });

  it('does nothing in a room that is not encrypted', async () => {
    rooms.set(KEY.roomId, room(KEY.roomId, false));
    const service = setup();
    service.attach(KEY, client);

    service.startOlderSearch();
    await flush();

    expect(loadHistoryScan).not.toHaveBeenCalled();
    expect(service.searchOlder('x').state).toBe('idle');
  });

  it('reads failed when its code fails to load, and a start retries', async () => {
    const first = scanLoads();
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    first.reject();
    await flush();

    expect(service.searchOlder('x').state).toBe('failed');

    service.startOlderSearch();
    await flush();
    expect(loadHistoryScan).toHaveBeenCalledTimes(2);
    expect(FakeScan.instances[0].start).toHaveBeenCalledOnce();
  });

  it('stops the scan when App lock locks and keeps what it read', async () => {
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    const [scan] = FakeScan.instances;
    scan.records.set([record({ eventId: '$1', body: 'kept' })]);
    TestBed.tick();

    locked.set(true);
    TestBed.tick();

    expect(scan.stop).toHaveBeenCalledOnce();
    expect(service.searchOlder('kept')).toMatchObject({
      state: 'stopped',
      hits: [expect.objectContaining({ eventId: '$1' })],
    });
  });

  it('starts nothing while App lock is locked, and lets the scan read on by itself only when unlocked', async () => {
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    const [scan] = FakeScan.instances;
    expect(scan.mayResume?.()).toBe(true);
    scan.state.set('stopped');

    locked.set(true);
    TestBed.tick();
    expect(scan.mayResume?.()).toBe(false);
    service.startOlderSearch();
    expect(scan.start).toHaveBeenCalledOnce();

    locked.set(false);
    TestBed.tick();
    service.startOlderSearch();
    expect(scan.start).toHaveBeenCalledTimes(2);
  });

  it('builds no scan while App lock is locked', async () => {
    locked.set(true);
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();

    expect(loadHistoryScan).not.toHaveBeenCalled();
    expect(service.searchOlder('x').state).toBe('idle');
  });

  it('stops the scan, and a stop while it loads keeps it from starting', async () => {
    const load = scanLoads();
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    service.stopOlderSearch();
    expect(service.searchOlder('x').state).toBe('idle');
    load.resolve();
    await flush();

    const [scan] = FakeScan.instances;
    expect(scan.start).not.toHaveBeenCalled();
    service.startOlderSearch();
    service.stopOlderSearch();
    expect(scan.start).toHaveBeenCalledOnce();
    expect(scan.stop).toHaveBeenCalledOnce();
  });

  it('shows and resumes the scan the store held, in the session mode', async () => {
    await setMode('session');
    const held: HeldScan = {
      records: [record({ eventId: '$held', body: 'kept text' })],
      resumeToken: 't1',
      done: false,
      gaps: [],
      unreadableIds: ['$u1', '$u2'],
    };
    store.take.mockReturnValueOnce(held);
    const service = setup();
    service.attach(KEY, client);
    await flush();

    expect(store.take).toHaveBeenCalledWith(ME, KEY.roomId);
    const [scan] = FakeScan.instances;
    expect(scan.seed).toBe(held);
    expect(scan.start).not.toHaveBeenCalled();
    expect(service.searchOlder('kept').hits.map((hit) => hit.eventId)).toEqual([
      '$held',
    ]);

    service.startOlderSearch();
    await flush();
    expect(FakeScan.instances).toHaveLength(1);
    expect(scan.start).toHaveBeenCalledOnce();
  });

  it('disposes the scan on release and hands it to the store', async () => {
    await setMode('session');
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    const [scan] = FakeScan.instances;
    scan.records.set([record({ eventId: '$1', body: 'one' })]);

    service.release();

    expect(scan.dispose).toHaveBeenCalledOnce();
    expect(store.hold).toHaveBeenCalledWith(ME, KEY.roomId, {
      records: [expect.objectContaining({ eventId: '$1' })],
      resumeToken: 't9',
      done: false,
      gaps: [],
      unreadableIds: [],
    });
    expect(service.searchOlder('one')).toMatchObject({
      state: 'idle',
      hits: [],
    });
  });

  it('hands the scan to the store after the conversation closed, when the store loads late', async () => {
    const conversation = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const service = conversation.runInContext(
      () => new ConversationSearchController(),
    );
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();
    FakeScan.instances[0].records.set([record({ eventId: '$1' })]);
    await setMode('session');

    // As the timeline factory releases a conversation: its injector goes at once.
    service.release();
    conversation.destroy();
    await flush();

    expect(store.hold).toHaveBeenCalledWith(ME, KEY.roomId, {
      records: [expect.objectContaining({ eventId: '$1' })],
      resumeToken: 't9',
      done: false,
      gaps: [],
      unreadableIds: [],
    });
  });

  it('builds the scan on a later start when the room was missing as it loaded', async () => {
    const load = scanLoads();
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    rooms.delete(KEY.roomId);
    load.resolve();
    await flush();
    expect(FakeScan.instances).toEqual([]);

    rooms.set(KEY.roomId, room(KEY.roomId));
    service.startOlderSearch();
    await flush();

    expect(FakeScan.instances).toHaveLength(1);
    expect(FakeScan.instances[0].start).toHaveBeenCalledOnce();
  });

  it('does not load the store to release a scan in the room-open mode', async () => {
    const service = setup();
    service.attach(KEY, client);
    service.startOlderSearch();
    await flush();

    service.release();
    await flush();

    expect(FakeScan.instances[0].dispose).toHaveBeenCalledOnce();
    expect(loadScannedHistoryStore).not.toHaveBeenCalled();
  });

  describe('when the conversation goes while something loads', () => {
    it('starts no scan after a release during the code load', async () => {
      const load = scanLoads();
      const service = setup();
      service.attach(KEY, client);
      service.startOlderSearch();

      service.release();
      load.resolve();
      await flush();

      expect(FakeScan.instances).toEqual([]);
      expect(service.searchOlder('x').state).toBe('idle');
    });

    it('lands nothing for the previous conversation after a re-attach', async () => {
      const load = scanLoads();
      const service = setup();
      service.attach(KEY, client);
      service.startOlderSearch();

      service.attach(OTHER_KEY, client);
      load.resolve();
      await flush();

      expect(FakeScan.instances).toEqual([]);
      expect(service.searchOlder('x').state).toBe('idle');
      service.startOlderSearch();
      await flush();
      expect(FakeScan.instances.map((scan) => scan.room)).toEqual([
        rooms.get(OTHER_KEY.roomId),
      ]);
    });

    it('takes nothing from the store after a release during its load', async () => {
      await setMode('session');
      const resolveStore = storeLoads();
      const service = setup();
      service.attach(KEY, client);

      service.release();
      resolveStore();
      await flush();

      expect(store.take).not.toHaveBeenCalled();
      expect(FakeScan.instances).toEqual([]);
    });

    it('hands a taken scan back when released before its scan was built', async () => {
      await setMode('session');
      const held: HeldScan = {
        records: [record({ eventId: '$held' })],
        resumeToken: 't1',
        done: false,
        gaps: [],
        unreadableIds: [],
      };
      store.take.mockReturnValueOnce(held);
      const load = scanLoads();
      const service = setup();
      service.attach(KEY, client);
      await flush();

      service.release();
      load.resolve();
      await flush();

      expect(FakeScan.instances).toEqual([]);
      expect(store.hold).toHaveBeenCalledWith(ME, KEY.roomId, held);
      expect(service.searchOlder('x').hits).toEqual([]);
    });
  });
});
