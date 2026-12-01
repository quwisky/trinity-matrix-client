import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PREFERENCE_STORAGE_ADAPTER,
  PreferenceStoreService,
} from '@trinity/runtime/preferences';
import {
  MatrixEvent,
  Room,
  RoomEvent,
  createClient,
  type MatrixClient,
} from 'matrix-js-sdk';
import { firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeldScan } from './history-scan';
import { ScannedHistoryStore } from './scanned-history.store';
import { SEARCH_MEMORY_LOCKED } from './search-memory-locked.token';
import {
  SEARCH_MEMORY_PREFERENCE,
  type SearchMemoryMode,
} from './search-memory.preference';

const scan = (body: string): HeldScan => ({
  records: [
    {
      eventId: `$${body}`,
      sender: '@a:hs',
      ts: 1,
      body,
      shield: null,
      threadRootId: null,
    },
  ],
  resumeToken: 't1',
  done: false,
  gaps: [],
  unreadableIds: [],
});

const newClient = () => createClient({ baseUrl: 'https://hs' });

/** A room of `client` whose live events reach the client, as sync wires them. */
function syncedRoom(client: MatrixClient, roomId: string): Room {
  const room = new Room(roomId, client, '@me:hs');
  client.reEmitter.reEmit(room, [RoomEvent.Timeline]);
  return room;
}

const redaction = (roomId: string, redacts: string) =>
  new MatrixEvent({
    event_id: `$red-${redacts}`,
    room_id: roomId,
    type: 'm.room.redaction',
    sender: '@a:hs',
    origin_server_ts: 2,
    redacts,
    content: { redacts },
  });

function setup(mode: SearchMemoryMode = 'session') {
  const clients = new Map<string, MatrixClient>([
    ['@me:hs', newClient()],
    ['@other:hs', newClient()],
  ]);
  const accountIds = signal<readonly string[]>([...clients.keys()]);
  const locked = signal(false);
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
      {
        provide: MatrixClientService,
        useValue: {
          accountIds: accountIds.asReadonly(),
          clientFor: (id: string) => clients.get(id) ?? null,
        },
      },
      { provide: SEARCH_MEMORY_LOCKED, useValue: locked.asReadonly() },
    ],
  });
  const preferences = TestBed.inject(PreferenceStoreService);
  const setMode = (next: SearchMemoryMode) =>
    firstValueFrom(
      preferences.setPreference(
        SEARCH_MEMORY_PREFERENCE,
        INSTALLATION_PREFERENCE_CONTEXT,
        next,
      ),
    );
  return {
    store: TestBed.inject(ScannedHistoryStore),
    setMode,
    ready: setMode(mode),
    clients,
    accountIds,
    locked,
  };
}

describe('ScannedHistoryStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('holds nothing while the room is open is the choice', async () => {
    const { store, ready } = setup('room-open');
    await ready;

    store.hold('@me:hs', '!r', scan('a'));

    expect(store.take('@me:hs', '!r')).toBeNull();
  });

  it('gives back a held scan once, in session mode', async () => {
    const { store, ready } = setup();
    await ready;
    const held = scan('a');

    store.hold('@me:hs', '!r', held);

    expect(store.take('@me:hs', '!r')).toBe(held);
    expect(store.take('@me:hs', '!r')).toBeNull();
  });

  it('clears one account and keeps the others', async () => {
    const { store, ready } = setup();
    await ready;
    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@other:hs', '!r', scan('b'));

    store.clearAccount('@me:hs');

    expect(store.take('@me:hs', '!r')).toBeNull();
    expect(store.take('@other:hs', '!r')).not.toBeNull();
  });

  it('empties when the choice turns to while the room is open', async () => {
    const { store, ready, setMode } = setup();
    await ready;
    store.hold('@me:hs', '!r', scan('a'));

    await setMode('room-open');
    TestBed.tick();

    expect(store.take('@me:hs', '!r')).toBeNull();
  });

  it('is empty once App lock locks', async () => {
    const { store, ready, locked } = setup();
    await ready;
    TestBed.tick();
    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@other:hs', '!r', scan('b'));

    locked.set(true);
    TestBed.tick();

    expect(store.take('@me:hs', '!r')).toBeNull();
    expect(store.take('@other:hs', '!r')).toBeNull();
  });

  it('drops a removed account and keeps the others', async () => {
    const { store, ready, clients, accountIds } = setup();
    await ready;
    TestBed.tick();
    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@other:hs', '!r', scan('b'));

    clients.delete('@me:hs');
    accountIds.set(['@other:hs']);
    TestBed.tick();

    expect(store.take('@me:hs', '!r')).toBeNull();
    expect(store.take('@other:hs', '!r')).not.toBeNull();
  });

  it('drops an account whose client was replaced and keeps the others', async () => {
    const { store, ready, clients, accountIds } = setup();
    await ready;
    TestBed.tick();
    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@other:hs', '!r', scan('b'));

    clients.set('@me:hs', newClient());
    accountIds.set([...clients.keys()]);
    TestBed.tick();

    expect(store.take('@me:hs', '!r')).toBeNull();
    expect(store.take('@other:hs', '!r')).not.toBeNull();
  });

  it('holds nothing for an account whose client is already gone', async () => {
    const { store, ready, clients, accountIds } = setup();
    await ready;
    TestBed.tick();
    clients.delete('@me:hs');
    accountIds.set(['@other:hs']);
    TestBed.tick();

    store.hold('@me:hs', '!r', scan('a'));

    expect(store.take('@me:hs', '!r')).toBeNull();
  });

  it('gives nothing back once locked, before the store has emptied', async () => {
    const { store, ready, locked } = setup();
    await ready;
    TestBed.tick();
    store.hold('@me:hs', '!r', scan('a'));

    locked.set(true);

    expect(store.take('@me:hs', '!r')).toBeNull();
  });

  it('drops a held message once it is redacted, in its own room only', async () => {
    const { store, ready, clients } = setup();
    await ready;
    const client = clients.get('@me:hs') as MatrixClient;
    const room = syncedRoom(client, '!r');
    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@me:hs', '!s', scan('a'));

    await room.addLiveEvents([redaction('!r', '$a')], { addToState: false });

    expect(store.take('@me:hs', '!r')?.records).toEqual([]);
    expect(store.take('@me:hs', '!s')?.records).toHaveLength(1);
  });

  it('listens to an account only while it holds a scan', async () => {
    const { store, ready, clients } = setup();
    await ready;
    const client = clients.get('@me:hs') as MatrixClient;
    const before = client.listenerCount(RoomEvent.Timeline);

    store.hold('@me:hs', '!r', scan('a'));
    store.hold('@me:hs', '!s', scan('b'));
    expect(client.listenerCount(RoomEvent.Timeline)).toBe(before + 1);
    store.take('@me:hs', '!r');
    expect(client.listenerCount(RoomEvent.Timeline)).toBe(before + 1);
    store.take('@me:hs', '!s');
    expect(client.listenerCount(RoomEvent.Timeline)).toBe(before);

    store.hold('@me:hs', '!r', scan('a'));
    store.clearAll();
    expect(client.listenerCount(RoomEvent.Timeline)).toBe(before);
  });

  it('keeps what it holds out of browser storage', async () => {
    const indexedDB = { open: vi.fn() };
    vi.stubGlobal('indexedDB', indexedDB);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { store, ready } = setup();
    await ready;
    setItem.mockClear();

    store.hold('@me:hs', '!r', scan('secret body'));
    store.take('@me:hs', '!r');
    store.clearAll();

    expect(setItem).not.toHaveBeenCalled();
    expect(indexedDB.open).not.toHaveBeenCalled();
    setItem.mockRestore();
  });
});
