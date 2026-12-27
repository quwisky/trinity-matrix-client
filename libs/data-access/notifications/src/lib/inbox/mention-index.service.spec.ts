import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { SessionStorageService } from '@trinity/platform-native';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
  type PreferenceStorageReadOutcome,
} from '@trinity/runtime/preferences';
import {
  FeatureSupport,
  MatrixEvent,
  MatrixEventEvent,
  Room,
  RoomEvent,
  SyncState,
  THREAD_RELATION_TYPE,
  Thread,
  createClient,
  type IEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  Observable,
  Subject,
  Subscription,
  TimeoutError,
  firstValueFrom,
  of,
  throwError,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KEEP_MENTION_RECORD_PREFERENCE,
  MentionInboxPreferences,
  SHOW_INBOX_PREFERENCE,
  provideMentionInboxPreferences,
} from './mention-inbox.preferences';
import { FakeMentionStore } from './mention-index.spec-harness';
import { HostLifecycleService } from '@trinity/runtime/host';
import { MENTION_INDEX_STORE } from './mention-index-store';
import { MentionIndexService } from './mention-index.service';

const ME = '@me:hs';
const TS = Date.UTC(2026, 9, 31);
const SHOW = SHOW_INBOX_PREFERENCE.persistence.key;
const KEEP = KEEP_MENTION_RECORD_PREFERENCE.persistence.key;
const STOPPED = 'mention index: recording stopped';

type Handler = (...args: unknown[]) => void;

/** A client shaped like the bits the recorder reads, with a real listener set. */
function fakeClient(userId: string) {
  const listeners = new Map<string, Set<Handler>>();
  const emit = (type: string, ...args: unknown[]): void => {
    for (const handler of listeners.get(type) ?? []) handler(...args);
  };
  return {
    getUserId: () => userId,
    getPushActionsForEvent: vi.fn(
      (_event: MatrixEvent, _force?: boolean): unknown => ({
        notify: true,
        tweaks: { highlight: true },
      }),
    ),
    store: { save: vi.fn((_force?: boolean) => Promise.resolve()) },
    getSyncState: vi.fn((): SyncState | null => SyncState.Prepared),
    getSyncStateData: () => ({ fromCache: true }),
    on: vi.fn((type: string, handler: Handler) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(handler));
    }),
    off: vi.fn((type: string, handler: Handler) => {
      listeners.get(type)?.delete(handler);
    }),
    bound: (type: string) => listeners.get(type)?.size ?? 0,
    live: (event: MatrixEvent) =>
      emit(RoomEvent.Timeline, event, undefined, false, false, {
        liveEvent: true,
      }),
    scrollback: (event: MatrixEvent) =>
      emit(RoomEvent.Timeline, event, undefined, true, false, {
        liveEvent: false,
      }),
    decrypted: (event: MatrixEvent) => emit(MatrixEventEvent.Decrypted, event),
  };
}

type FakeClient = ReturnType<typeof fakeClient>;

function message(id: string, overrides: Partial<IEvent> = {}): MatrixEvent {
  return new MatrixEvent({
    event_id: id,
    room_id: '!r:hs',
    sender: '@alice:hs',
    type: 'm.room.message',
    origin_server_ts: TS,
    content: { body: 'hi @me' },
    ...overrides,
  });
}

function encrypted(id: string): MatrixEvent {
  return message(id, { type: 'm.room.encrypted', content: {} });
}

async function decrypt(event: MatrixEvent, ok = true): Promise<void> {
  await event.attemptDecryption(
    {
      decryptEvent: () =>
        ok
          ? Promise.resolve({
              clearEvent: { type: 'm.room.message', content: { body: 'hi' } },
            })
          : Promise.reject(new Error('no key')),
    } as never,
    { isRetry: true },
  );
}

let subscriptions = new Subscription();

/** Drains the store's promises and the reconcile effect. */
async function flush(): Promise<void> {
  if (vi.isFakeTimers()) {
    await vi.advanceTimersByTimeAsync(0);
  } else {
    await new Promise((resolve) => setTimeout(resolve));
  }
  TestBed.tick();
}

/** A real SDK client and room, with the client re-emitting the room as `sync.js` does. */
function realRoom() {
  const client = createClient({
    baseUrl: 'http://127.0.0.1:9',
    userId: ME,
    accessToken: 't',
    deviceId: 'D',
  });
  client.supportsThreads = () => true;
  client.http.authedRequest = (() =>
    Promise.resolve({
      chunk: [],
      state: [],
      start: 't',
      end: null,
    })) as never;
  vi.spyOn(client, 'getPushActionsForEvent').mockReturnValue({
    notify: true,
    tweaks: { highlight: true },
  });
  const room = new Room('!r:hs', client, ME);
  client.store.storeRoom(room);
  const liveIds: (string | undefined)[] = [];
  room.on(RoomEvent.Timeline, (event, eventRoom, toStart, removed, data) => {
    if (data.liveEvent) {
      liveIds.push(event.getId());
    }
    client.emit(RoomEvent.Timeline, event, eventRoom, toStart, removed, data);
  });
  return { client, room, liveIds };
}

function threadReply(
  id: string,
  root: string,
  overrides: Partial<IEvent> = {},
): MatrixEvent {
  return message(id, {
    content: {
      body: 'hi @me',
      'm.relates_to': { rel_type: THREAD_RELATION_TYPE.name, event_id: root },
    },
    ...overrides,
  });
}

function setup(
  opts: {
    stored?: Record<string, unknown>;
    unreadable?: readonly string[];
    accounts?: readonly string[];
    /** The account registry's answer; defaults to the signed-in accounts. */
    registry?: Observable<{ userId: string }[]>;
    /** Holds every preference read until it emits. */
    readsHeld?: Subject<void>;
    /** A real SDK client for the first account, in place of the fake. */
    realClient?: MatrixClient;
  } = {},
) {
  const accounts = opts.accounts ?? [ME];
  const stored = opts.stored ?? {};
  const unreadable = opts.unreadable ?? [];
  const adapter: PreferenceStorageAdapter = {
    read: ({ key }) =>
      new Observable<PreferenceStorageReadOutcome>((subscriber) => {
        const answer = (): void => {
          subscriber.next(
            unreadable.includes(key)
              ? { kind: 'unavailable', diagnostic: { code: 'storage-down' } }
              : key in stored
                ? {
                    kind: 'found',
                    payload: JSON.stringify({
                      version: 1,
                      value: stored[key],
                    }),
                  }
                : { kind: 'missing' },
          );
          subscriber.complete();
        };
        if (opts.readsHeld) {
          return opts.readsHeld.subscribe(answer);
        }
        answer();
        return undefined;
      }),
    write: () => of({ kind: 'completed' as const }),
  };
  const clients = new Map<string, FakeClient>(
    accounts.map((id) => [id, fakeClient(id)]),
  );
  if (opts.realClient) {
    clients.set(accounts[0] ?? ME, opts.realClient as never);
  }
  const accountIds = signal<readonly string[]>(accounts);
  const clientStarted = new Subject<string>();
  const store = new FakeMentionStore();
  const lifecycle = new Subject<{ kind: 'active' | 'background' }>();
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideMentionInboxPreferences(),
      { provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter },
      { provide: MENTION_INDEX_STORE, useValue: store },
      {
        provide: HostLifecycleService,
        useValue: { events: lifecycle.asObservable() },
      },
      {
        provide: MatrixClientService,
        useValue: {
          accountIds: accountIds.asReadonly(),
          clientStarted,
          clientFor: (id: string) => clients.get(id) ?? null,
        },
      },
      {
        provide: SessionStorageService,
        useValue: {
          list: () =>
            opts.registry ?? of(accounts.map((userId) => ({ userId }))),
        },
      },
    ],
  });
  const service = TestBed.inject(MentionIndexService);
  const run = async (): Promise<Subscription> => {
    const subscription = service.run().subscribe();
    subscriptions.add(subscription);
    await flush();
    return subscription;
  };
  return {
    service,
    store,
    lifecycle,
    clients,
    accountIds,
    /** A client going live, before Angular next runs its effects. */
    startClient: (id: string): FakeClient => {
      const started = fakeClient(id);
      clients.set(id, started);
      accountIds.update((ids) => [...new Set([...ids, id])]);
      clientStarted.next(id);
      return started;
    },
    run,
    client: clients.get(accounts[0] ?? ME) as FakeClient,
    prefs: TestBed.inject(MentionInboxPreferences),
  };
}

afterEach(() => {
  subscriptions.unsubscribe();
  subscriptions = new Subscription();
  vi.restoreAllMocks();
});

describe('MentionIndexService', () => {
  it('records a highlighted live event as eventId, roomId and ts only', async () => {
    const { client, store, run, service } = setup();
    await run();
    expect(service.recording()).toBe(true);

    client.live(message('$a'));
    await flush();

    expect(store.rows(ME)).toEqual([
      { eventId: '$a', roomId: '!r:hs', ts: TS },
    ]);
    expect(Object.keys(store.rows(ME)[0] ?? {}).sort()).toEqual([
      'eventId',
      'roomId',
      'ts',
    ]);
  });

  it('dates a mention from the future by when it arrived', async () => {
    const { client, store, run } = setup();
    await run();
    const before = Date.now();

    client.live(message('$ahead', { origin_server_ts: before + 1e9 }));
    await flush();

    const [row] = store.rows(ME);
    expect(row.ts).toBeGreaterThanOrEqual(before);
    expect(row.ts).toBeLessThanOrEqual(Date.now());
  });

  it('records a mention that arrives before Angular runs its effects', async () => {
    const { store, run, startClient } = setup({ accounts: [] });
    await run();

    startClient(ME).live(message('$while-closed'));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$while-closed']);
  });

  it('attaches nothing to a client that starts while the record is off', async () => {
    const { run, startClient } = setup({
      accounts: [],
      stored: { [KEEP]: false },
    });
    await run();

    expect(startClient(ME).bound(RoomEvent.Timeline)).toBe(0);
  });

  it('has no age or sync-state gate on a live event after replay', async () => {
    const { client, store, run } = setup();
    await run();

    const states = [
      SyncState.Prepared,
      SyncState.Syncing,
      SyncState.Catchup,
      SyncState.Reconnecting,
    ];
    for (const state of states) {
      client.getSyncState.mockReturnValue(state);
      client.live(
        message(`$${state}`, { unsigned: { age: 3 * 60 * 60 * 1000 } }),
      );
    }
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(
      states.map((state) => `$${state}`),
    );
  });

  it('records nothing from a cached replay on a real room, threads included', async () => {
    Thread.setServerSideSupport(FeatureSupport.Stable);
    try {
      const { client, room, liveIds } = realRoom();
      const { store, run } = setup({ realClient: client });
      await run();
      expect(client.getSyncState()).toBeNull();
      const held = threadReply('$held', '$root', {
        type: 'm.room.encrypted',
      });

      await room.addLiveEvents(
        [
          message('$plain'),
          message('$root'),
          threadReply('$reply', '$root'),
          held,
        ],
        { fromCache: true, addToState: false },
      );
      // `sync.js` sets Prepared as soon as the replay has been processed.
      vi.spyOn(client, 'getSyncState').mockReturnValue(SyncState.Prepared);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await flush();
      expect(liveIds).toEqual(expect.arrayContaining(['$root', '$reply']));
      expect(store.rows(ME)).toEqual([]);

      // A decrypt finishing after the replay doesn't record what the replay held.
      await decrypt(held);
      client.emit(MatrixEventEvent.Decrypted, held);
      await flush();
      expect(store.rows(ME)).toEqual([]);

      await room.addLiveEvents(
        [message('$new'), threadReply('$new-reply', '$root')],
        { fromCache: false, addToState: false },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      await flush();
      expect(store.rows(ME).map((row) => row.eventId)).toEqual(
        expect.arrayContaining(['$new', '$new-reply']),
      );
      expect(store.rows(ME).map((row) => row.eventId)).not.toContain('$reply');
      client.stopClient();
    } finally {
      Thread.setServerSideSupport(FeatureSupport.None);
    }
  });

  it('skips m.replace edits, after decryption too, and keeps other relations', async () => {
    const { client, store, run } = setup();
    await run();
    const relatesTo = { rel_type: 'm.replace', event_id: '$original' };
    const held = message('$held', {
      type: 'm.room.encrypted',
      content: { 'm.relates_to': relatesTo },
    });

    client.live(
      message('$edit', {
        content: { body: '* hi', 'm.relates_to': relatesTo },
      }),
    );
    client.live(held);
    await decrypt(held);
    client.decrypted(held);
    client.live(threadReply('$reply', '$root'));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$reply']);
  });

  it('waits for Decrypted, then re-checks with force', async () => {
    const { client, store, run } = setup();
    await run();
    const event = encrypted('$e');

    client.live(event);
    await flush();
    expect(client.getPushActionsForEvent).not.toHaveBeenCalled();
    expect(store.rows(ME)).toEqual([]);

    await decrypt(event);
    client.decrypted(event);
    await flush();
    expect(client.getPushActionsForEvent).toHaveBeenCalledWith(event, true);
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$e']);
  });

  it('ignores scrollback that decrypts later', async () => {
    const { client, store, run } = setup();
    await run();
    const event = encrypted('$old');

    client.scrollback(event);
    await decrypt(event);
    client.decrypted(event);
    await flush();

    expect(store.rows(ME)).toEqual([]);
  });

  it('keeps a failed decryption pending for a later retry', async () => {
    const { client, store, run } = setup();
    await run();
    const event = encrypted('$e');

    client.live(event);
    await decrypt(event, false);
    client.decrypted(event);
    await flush();
    expect(client.getPushActionsForEvent).not.toHaveBeenCalled();

    await decrypt(event);
    client.decrypted(event);
    await flush();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$e']);
  });

  it('holds an event whose decryption failed before its timeline emit', async () => {
    const { client, store, run } = setup();
    await run();
    const event = encrypted('$e');
    await decrypt(event, false);

    client.live(event);
    await flush();
    expect(client.getPushActionsForEvent).not.toHaveBeenCalled();

    await decrypt(event);
    client.decrypted(event);
    await flush();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$e']);
  });

  it('caps pending decryptions at 500', async () => {
    const { client, store, run } = setup();
    await run();
    const events = Array.from({ length: 501 }, (_, i) =>
      encrypted(`$e${String(i)}`),
    );
    for (const event of events) client.live(event);

    for (const event of [events[0], events[1]] as MatrixEvent[]) {
      await decrypt(event);
      client.decrypted(event);
    }
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$e1']);
  });

  it("skips the person's own messages", async () => {
    const { client, store, run } = setup();
    await run();

    client.live(message('$mine', { sender: ME }));
    await flush();

    expect(store.rows(ME)).toEqual([]);
  });

  it('skips an event the rules do not highlight, as in a muted room', async () => {
    const { client, store, run } = setup();
    await run();

    client.getPushActionsForEvent.mockReturnValue({
      notify: false,
      tweaks: {},
    });
    client.live(message('$muted'));
    client.getPushActionsForEvent.mockReturnValue({
      notify: true,
      tweaks: {},
    });
    client.live(message('$ordinary'));
    client.getPushActionsForEvent.mockReturnValue(null);
    client.live(message('$no-actions'));
    await flush();

    expect(store.rows(ME)).toEqual([]);
  });

  it('skips a redacted event', async () => {
    const { client, store, run } = setup();
    await run();

    client.live(
      message('$gone', {
        unsigned: { redacted_because: {} as never },
      }),
    );
    await flush();

    expect(store.rows(ME)).toEqual([]);
  });

  it('keeps listeners per account and swaps a replaced client', async () => {
    const { clients, accountIds, store, run } = setup({
      accounts: [ME, '@two:hs'],
    });
    await run();
    const first = clients.get(ME) as FakeClient;
    const second = clients.get('@two:hs') as FakeClient;

    first.live(message('$a'));
    second.live(message('$b'));
    await flush();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$a']);
    expect(store.rows('@two:hs').map((row) => row.eventId)).toEqual(['$b']);

    TestBed.tick();
    expect(first.bound(RoomEvent.Timeline)).toBe(1);

    const replaced = fakeClient(ME);
    clients.set(ME, replaced);
    accountIds.set([ME, '@two:hs']);
    TestBed.tick();
    expect(first.bound(RoomEvent.Timeline)).toBe(0);
    expect(first.bound(MatrixEventEvent.Decrypted)).toBe(0);
    expect(replaced.bound(RoomEvent.Timeline)).toBe(1);
    expect(second.bound(RoomEvent.Timeline)).toBe(1);

    clients.delete('@two:hs');
    accountIds.set([ME]);
    TestBed.tick();
    expect(second.bound(RoomEvent.Timeline)).toBe(0);
    expect(replaced.bound(RoomEvent.Timeline)).toBe(1);
  });

  it('never lets a throw reach the SDK emit', async () => {
    const { client, run } = setup();
    await run();
    client.getPushActionsForEvent.mockImplementation(() => {
      throw new Error('rules broke');
    });
    const event = encrypted('$e');
    client.live(event);
    await decrypt(event);

    expect(() => client.live(message('$a'))).not.toThrow();
    expect(() => client.decrypted(event)).not.toThrow();
  });

  it('stops recording for the session when a write fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service } = setup();
    await run();
    const put = vi.spyOn(store, 'put');

    store.failNextPut(new DOMException('', 'QuotaExceededError'));
    client.live(message('$a'));
    client.live(message('$b'));
    await flush();

    expect(service.recording()).toBe(false);
    expect(client.off).toHaveBeenCalledWith(
      RoomEvent.Timeline,
      expect.any(Function),
    );
    expect(put).toHaveBeenCalledTimes(1);
    // The one argument is the fixed text, so it holds no event, room or user ID.
    expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);
    expect(store.rows(ME)).toEqual([]);
  });

  it('tries again on a return to the foreground after a store error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service, lifecycle } = setup();
    await run();
    store.failNextPut(new DOMException('', 'UnknownError'));
    client.live(message('$a'));
    await flush();
    expect(service.recording()).toBe(false);

    lifecycle.next({ kind: 'background' });
    await flush();
    expect(service.recording()).toBe(false);

    lifecycle.next({ kind: 'active' });
    await flush();
    client.live(message('$b'));
    await flush();

    expect(service.recording()).toBe(true);
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$b']);
  });

  it('warns once when a full store fails again after each return', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service, lifecycle } = setup();
    await run();

    for (const id of ['$a', '$b', '$c']) {
      store.failNextPut(new DOMException('', 'QuotaExceededError'));
      client.live(message(id));
      await flush();
      expect(service.recording()).toBe(false);
      lifecycle.next({ kind: 'active' });
      await flush();
    }

    expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);
  });

  it('a return to the foreground starts nothing past a failed delete or an off switch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service, prefs, lifecycle } = setup();
    await run();
    vi.spyOn(store, 'deleteAll').mockRejectedValueOnce(new Error('blocked'));
    await firstValueFrom(service.deleteAll()).catch(() => undefined);
    expect(service.deleteFailed()).toBe(true);

    lifecycle.next({ kind: 'active' });
    await flush();
    expect(service.recording()).toBe(false);

    await firstValueFrom(service.deleteAll());
    expect(service.recording()).toBe(true);
    await firstValueFrom(prefs.setKeepRecord(false));
    lifecycle.next({ kind: 'active' });
    await flush();
    client.live(message('$a'));
    await flush();

    expect(service.recording()).toBe(false);
    expect(store.rows(ME)).toEqual([]);
  });

  it('ignores a return to the foreground once its run has ended', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service, lifecycle } = setup();
    const subscription = await run();
    store.failNextPut(new DOMException('', 'UnknownError'));
    client.live(message('$a'));
    await flush();

    subscription.unsubscribe();
    lifecycle.next({ kind: 'active' });
    await flush();

    expect(service.recording()).toBe(false);
    expect(lifecycle.observed).toBe(false);
  });

  it('skips a malformed event and keeps recording', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service } = setup();
    await run();

    client.live(message('$no-ts', { origin_server_ts: undefined }));
    client.live(message('$text-ts', { origin_server_ts: 'soon' as never }));
    client.live(message('$no-room', { room_id: undefined }));
    client.live(message('', { event_id: undefined }));
    client.live(message('$object-room', { room_id: {} as never }));
    client.live(message('', { event_id: {} as never }));
    client.live(message('$good'));
    await flush();

    expect(service.recording()).toBe(true);
    expect(client.bound(RoomEvent.Timeline)).toBe(1);
    expect(warn).not.toHaveBeenCalled();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$good']);
  });

  it('two recorders writing one event leave one row', async () => {
    const { client, store } = setup();
    const [one, two] = TestBed.runInInjectionContext(() => [
      new MentionIndexService(),
      new MentionIndexService(),
    ]) as [MentionIndexService, MentionIndexService];
    subscriptions.add(one.run().subscribe());
    subscriptions.add(two.run().subscribe());
    await flush();
    const put = vi.spyOn(store, 'put');

    client.live(message('$a'));
    await flush();

    expect(put).toHaveBeenCalledTimes(2);
    expect(store.rows(ME)).toHaveLength(1);
  });

  it('records nothing while recording is not allowed', async () => {
    const { client, run, service } = setup({ stored: { [KEEP]: false } });
    await run();

    expect(service.recording()).toBe(false);
    expect(client.on).not.toHaveBeenCalled();
  });

  it('writes nothing once a switch goes off, before the listeners detach', async () => {
    const { client, store, run, prefs } = setup();
    await run();
    const put = vi.spyOn(store, 'put');

    client.live(message('$queued'));
    await firstValueFrom(prefs.setKeepRecord(false));
    client.live(message('$late'));
    await flush();

    expect(put).not.toHaveBeenCalled();
    expect(client.bound(RoomEvent.Timeline)).toBe(0);
  });

  it('starts recording when a switch turns back on', async () => {
    const { client, store, run, prefs } = setup({ stored: { [KEEP]: false } });
    await run();

    await firstValueFrom(prefs.setKeepRecord(true));
    TestBed.tick();
    client.live(message('$a'));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$a']);
  });

  it('at start with a switch read as off, deletes everything', async () => {
    for (const stored of [{ [SHOW]: false }, { [KEEP]: false }]) {
      const { store, run, service } = setup({ stored });
      const sweep = vi.spyOn(store, 'keepOnlyAccounts');
      const deleteAll = vi
        .spyOn(store, 'deleteAll')
        .mockRejectedValueOnce(new Error('blocked'));
      await store.put(ME, { eventId: '$a', roomId: '!r:hs', ts: TS }, TS);

      const first = await run();
      expect(service.deleteFailed()).toBe(true);
      expect(store.rows(ME)).toHaveLength(1);
      first.unsubscribe();

      // The next start is the retry.
      await run();
      expect(deleteAll).toHaveBeenCalledTimes(2);
      expect(service.deleteFailed()).toBe(false);
      expect(store.rows(ME)).toEqual([]);
      expect(sweep).not.toHaveBeenCalled();
    }
  });

  it('at start with an unreadable setting, records nothing and deletes nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const options of [
      { unreadable: [KEEP] },
      { unreadable: [SHOW] },
      { unreadable: [KEEP], stored: { [SHOW]: false } },
      { stored: { [SHOW]: 'yes' } },
    ]) {
      warn.mockClear();
      const { client, store, run, prefs, service } = setup(options);
      const deleteAll = vi.spyOn(store, 'deleteAll');
      const sweep = vi.spyOn(store, 'keepOnlyAccounts');
      await store.put(ME, { eventId: '$a', roomId: '!r:hs', ts: TS }, TS);

      await run();

      expect(service.recording()).toBe(false);
      expect(client.on).not.toHaveBeenCalled();
      expect(deleteAll).not.toHaveBeenCalled();
      expect(sweep).not.toHaveBeenCalled();
      expect(store.rows(ME)).toHaveLength(1);
      expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);

      // Recording stays stopped for the session even once both switches read on.
      await firstValueFrom(prefs.setShowInbox(true));
      await firstValueFrom(prefs.setKeepRecord(true));
      await flush();
      expect(prefs.recordAllowed()).toBe(true);
      expect(service.recording()).toBe(false);
      expect(client.on).not.toHaveBeenCalled();
    }
  });

  it('at start with the settings read throwing, records nothing and deletes nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, prefs, service } = setup();
    vi.spyOn(prefs, 'init').mockReturnValue(
      throwError(() => new Error('read failed')),
    );
    const deleteAll = vi.spyOn(store, 'deleteAll');

    await run();

    expect(service.recording()).toBe(false);
    expect(client.on).not.toHaveBeenCalled();
    expect(deleteAll).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);
  });

  it('at start with recording allowed, forgets accounts no longer stored', async () => {
    const { store, run } = setup();
    const deleteAll = vi.spyOn(store, 'deleteAll');
    await store.put('@gone:hs', { eventId: '$g', roomId: '!r:hs', ts: TS }, TS);
    await store.put(ME, { eventId: '$a', roomId: '!r:hs', ts: TS }, TS);

    await run();

    expect(store.rows('@gone:hs')).toEqual([]);
    expect(store.rows(ME)).toHaveLength(1);
    expect(deleteAll).not.toHaveBeenCalled();
  });

  it('at start with an empty registry, deletes the store rather than creating it', async () => {
    const { store, run, service } = setup({ registry: of([]) });
    const sweep = vi.spyOn(store, 'keepOnlyAccounts');
    const deleteAll = vi
      .spyOn(store, 'deleteAll')
      .mockRejectedValueOnce(new Error('blocked'));

    await run();

    // Opening it would leave an empty database behind, even straight after Erase all data.
    expect(sweep).not.toHaveBeenCalled();
    expect(deleteAll).toHaveBeenCalledOnce();
    // Nobody asked for this delete, so there's no failure to report, and the next start retries.
    expect(service.deleteFailed()).toBe(false);
    expect(service.recording()).toBe(true);
  });

  it('at start with an empty registry, forgets every account', async () => {
    const { store, run } = setup({ registry: of([]) });
    await store.put('@gone:hs', { eventId: '$g', roomId: '!r:hs', ts: TS }, TS);

    await run();

    expect(store.rows('@gone:hs')).toEqual([]);
  });

  it('at start with an unreadable registry, skips the sweep and records', async () => {
    for (const registry of [
      throwError(() => new Error('registry down')),
      // A corrupt blob answers, but says nothing about the accounts.
      of(undefined) as unknown as Observable<{ userId: string }[]>,
      of([{}]) as unknown as Observable<{ userId: string }[]>,
      of([{ userId: ME }, { userId: '' }]),
      of([{ userId: ME }, { userId: 7 }]) as never,
    ]) {
      const { client, store, run, service } = setup({ registry });
      const sweep = vi.spyOn(store, 'keepOnlyAccounts');
      await store.put(
        '@gone:hs',
        { eventId: '$g', roomId: '!r:hs', ts: TS },
        TS,
      );

      await run();
      expect(sweep).not.toHaveBeenCalled();
      expect(store.rows('@gone:hs')).toHaveLength(1);
      expect(service.recording()).toBe(true);

      client.live(message('$a'));
      await flush();
      expect(store.rows(ME)).toHaveLength(1);
    }
  });

  it('a failed sweep leaves recording on', async () => {
    const { client, store, run, service } = setup();
    vi.spyOn(store, 'keepOnlyAccounts').mockRejectedValueOnce(new Error('no'));

    await run();
    client.live(message('$a'));
    await flush();

    expect(service.recording()).toBe(true);
    expect(store.rows(ME)).toHaveLength(1);
  });

  it('a stop while the registry is read leaves the sweep out', async () => {
    const registry = new Subject<{ userId: string }[]>();
    const { store, run, service } = setup({ registry });
    const sweep = vi.spyOn(store, 'keepOnlyAccounts');
    await run();

    service.stop().subscribe();
    registry.next([]);
    await flush();

    expect(sweep).not.toHaveBeenCalled();
  });

  it('reads the switches before the first write and the start-up work', async () => {
    const readsHeld = new Subject<void>();
    const { client, store, run } = setup({ readsHeld });
    const sweep = vi.spyOn(store, 'keepOnlyAccounts');

    await run();
    expect(client.on).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();

    readsHeld.next();
    await flush();
    readsHeld.next();
    await flush();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(client.bound(RoomEvent.Timeline)).toBe(1);
  });

  it('a stop during start-up starts nothing', async () => {
    const readsHeld = new Subject<void>();
    const { client, store, run, service } = setup({ readsHeld });
    const sweep = vi.spyOn(store, 'keepOnlyAccounts');

    await run();
    await firstValueFrom(service.stop());
    readsHeld.next();
    await flush();
    readsHeld.next();
    await flush();

    expect(sweep).not.toHaveBeenCalled();
    expect(service.recording()).toBe(false);
    expect(client.on).not.toHaveBeenCalled();
  });

  it('stop detaches at once and waits for the write in flight', async () => {
    const { client, store, run, service } = setup();
    await run();
    let release: () => void = () => undefined;
    const put = vi.spyOn(store, 'put').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    client.live(message('$in-flight'));
    client.live(message('$queued'));
    await new Promise((resolve) => setTimeout(resolve));

    const stopped = vi.fn();
    service.stop().subscribe({ complete: stopped });
    expect(client.bound(RoomEvent.Timeline)).toBe(0);
    expect(service.recording()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(stopped).not.toHaveBeenCalled();

    release();
    await new Promise((resolve) => setTimeout(resolve));
    expect(stopped).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
  });

  it('releases the listeners when its run ends', async () => {
    const { client, run, service } = setup();
    const subscription = await run();

    subscription.unsubscribe();

    expect(service.recording()).toBe(false);
    expect(client.bound(RoomEvent.Timeline)).toBe(0);
    expect(client.bound(MatrixEventEvent.Decrypted)).toBe(0);
  });

  it('an earlier run ending leaves the newer one recording', async () => {
    const { client, run, service } = setup();
    const earlier = await run();
    await firstValueFrom(service.stop());
    await run();

    earlier.unsubscribe();

    expect(service.recording()).toBe(true);
    expect(client.bound(RoomEvent.Timeline)).toBe(1);
  });

  it('a write failure lasts for that run, not the next', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, service } = setup();
    const first = await run();
    store.failNextPut(new Error('storage'));
    client.live(message('$a'));
    await flush();
    expect(service.recording()).toBe(false);
    first.unsubscribe();

    await run();

    expect(service.recording()).toBe(true);
  });

  it('deleteAll sets deleteFailed on rejection and clears it on success', async () => {
    const { store, service } = setup();
    vi.spyOn(store, 'deleteAll').mockRejectedValueOnce(new Error('blocked'));

    await expect(firstValueFrom(service.deleteAll())).rejects.toThrow(
      'blocked',
    );
    expect(service.deleteFailed()).toBe(true);

    await firstValueFrom(service.deleteAll());
    expect(service.deleteFailed()).toBe(false);
    expect(store.deleted).toBe(true);
  });

  it('records nothing after a failed delete until a delete succeeds', async () => {
    const { client, store, run, service } = setup();
    await run();
    vi.spyOn(store, 'deleteAll').mockRejectedValueOnce(new Error('blocked'));

    await expect(firstValueFrom(service.deleteAll())).rejects.toThrow(
      'blocked',
    );
    TestBed.tick();
    expect(service.recording()).toBe(false);
    expect(client.bound(RoomEvent.Timeline)).toBe(0);

    await firstValueFrom(service.deleteAll());
    TestBed.tick();
    expect(service.recording()).toBe(true);
    expect(client.bound(RoomEvent.Timeline)).toBe(1);
  });

  it('the next start retries a failed delete even with the switch back on', async () => {
    const { client, store, run, service } = setup();
    await store.put(ME, { eventId: '$old', roomId: '!r:hs', ts: TS }, TS);
    const first = await run();
    const deleteAll = vi
      .spyOn(store, 'deleteAll')
      .mockRejectedValueOnce(new Error('blocked'));
    await expect(firstValueFrom(service.deleteAll())).rejects.toThrow(
      'blocked',
    );
    first.unsubscribe();

    // Still failing: no sweep, no recording.
    deleteAll.mockRejectedValueOnce(new Error('blocked'));
    const sweep = vi.spyOn(store, 'keepOnlyAccounts');
    const second = await run();
    expect(deleteAll).toHaveBeenCalledTimes(2);
    expect(service.deleteFailed()).toBe(true);
    expect(service.recording()).toBe(false);
    expect(client.bound(RoomEvent.Timeline)).toBe(0);
    expect(store.rows(ME)).toHaveLength(1);
    second.unsubscribe();

    await run();
    expect(deleteAll).toHaveBeenCalledTimes(3);
    expect(service.deleteFailed()).toBe(false);
    expect(store.rows(ME)).toEqual([]);
    expect(sweep).not.toHaveBeenCalled();
    expect(service.recording()).toBe(true);
    expect(client.bound(RoomEvent.Timeline)).toBe(1);
  });

  it('a successful delete lets a session stopped by a storage failure record again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, store, run, prefs, service } = setup();
    await run();
    store.failNextPut(new Error('storage'));
    client.live(message('$lost'));
    await flush();
    expect(service.recording()).toBe(false);

    await firstValueFrom(prefs.setKeepRecord(false));
    vi.spyOn(store, 'deleteAll').mockRejectedValueOnce(new Error('blocked'));
    await expect(firstValueFrom(service.deleteAll())).rejects.toThrow(
      'blocked',
    );
    await firstValueFrom(prefs.setKeepRecord(true));
    await flush();
    expect(service.recording()).toBe(false);

    await firstValueFrom(service.deleteAll());
    await flush();
    expect(service.recording()).toBe(true);
    client.live(message('$new'));
    await flush();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$new']);
  });

  it('turning a switch back on starts with an empty record', async () => {
    const { client, store, run, prefs, service } = setup();
    await run();
    client.live(message('$old'));
    await flush();
    expect(store.rows(ME)).toHaveLength(1);

    await firstValueFrom(prefs.setKeepRecord(false));
    await firstValueFrom(service.deleteAll());
    await firstValueFrom(prefs.setKeepRecord(true));
    await flush();
    expect(store.rows(ME)).toEqual([]);

    client.live(message('$new'));
    await flush();
    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$new']);
  });

  it('runs a delete after the writes queued before it', async () => {
    const { client, store, run, service } = setup();
    await run();

    for (const remove of [
      () => service.deleteAll(),
      () => service.forgetAccount(ME),
      () => service.forget(ME, ['$a']),
    ]) {
      client.live(message('$a'));
      await firstValueFrom(remove());
      expect(store.rows(ME)).toEqual([]);
    }
  });

  it('reads and forgets through the store', async () => {
    const { store, service } = setup();
    const row = (eventId: string, ts: number) => ({
      eventId,
      roomId: '!r:hs',
      ts,
    });
    const now = Date.now();
    await store.put(ME, row('$a', now - 2), now);
    await store.put(ME, row('$b', now - 1), now);
    await store.put('@two:hs', row('$c', now), now);

    expect(await firstValueFrom(service.page(ME, null, 1))).toEqual([
      row('$b', now - 1),
    ]);
    expect(
      await firstValueFrom(
        service.page(ME, { ts: now - 1, eventId: '$b' }, 10),
      ),
    ).toEqual([row('$a', now - 2)]);
    expect(await firstValueFrom(service.count())).toBe(3);
    expect(await firstValueFrom(service.count(ME))).toBe(2);

    await firstValueFrom(service.forget(ME, ['$a']));
    expect(store.rows(ME).map((r) => r.eventId)).toEqual(['$b']);

    await firstValueFrom(service.forgetAccount(ME));
    expect(store.rows(ME)).toEqual([]);
    expect(store.rows('@two:hs')).toHaveLength(1);
  });

  it('keeps out what forgetAccount deleted when a new client catches up, and only that', async () => {
    const { client, store, run, service } = setup();
    await run();
    client.live(message('$old'));
    await flush();

    await firstValueFrom(service.forgetAccount(ME));
    client.live(message('$old'));
    client.live(message('$new', { origin_server_ts: TS + 1 }));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$new']);
  });

  it('records mentions after a forget whatever time they carry', async () => {
    const { client, store, run, service } = setup();
    await run();
    client.live(message('$future', { origin_server_ts: TS + 1_000_000 }));
    await flush();

    await firstValueFrom(service.forgetAccount(ME));
    client.live(message('$later'));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$later']);
  });

  it('keeps out a deleted mention arriving while its forget is queued', async () => {
    const { client, store, run, service } = setup();
    await run();
    client.live(message('$old'));
    await flush();

    const forgotten = firstValueFrom(service.forgetAccount(ME));
    client.live(message('$old'));
    await forgotten;
    await flush();

    expect(store.rows(ME)).toEqual([]);
  });

  it('saves the sync position when turned on mid-session, so no restart replays what came before', async () => {
    const { client, prefs, run } = setup();
    await run();
    // A start's own catch-up is still to come, and is meant to be recorded.
    expect(client.store.save).not.toHaveBeenCalled();
    client.getSyncState.mockReturnValue(SyncState.Syncing);

    await firstValueFrom(prefs.setKeepRecord(false));
    await flush();
    expect(client.store.save).not.toHaveBeenCalled();

    await firstValueFrom(prefs.setKeepRecord(true));
    await flush();
    expect(client.store.save).toHaveBeenCalledWith(true);
  });

  it('keeps recording when saving the sync position fails', async () => {
    const { client, prefs, run, store } = setup();
    await run();
    client.getSyncState.mockReturnValue(SyncState.Syncing);
    client.store.save.mockRejectedValue(new Error('quota'));

    await firstValueFrom(prefs.setKeepRecord(false));
    await flush();
    await firstValueFrom(prefs.setKeepRecord(true));
    await flush();
    client.live(message('$a'));
    await flush();

    expect(store.rows(ME).map((row) => row.eventId)).toEqual(['$a']);
  });

  describe('a hung store', () => {
    const LIMIT = 10_000;
    const never = (): Promise<never> => new Promise(() => undefined);

    afterEach(() => {
      vi.useRealTimers();
    });

    it('fails a delete at the limit; Try again runs and stop settles', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, service, client } = setup();
      await run();
      vi.spyOn(store, 'deleteAll').mockImplementationOnce(never);

      const failed = expect(
        firstValueFrom(service.deleteAll()),
      ).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(LIMIT - 1);
      expect(service.deleteFailed()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await failed;

      expect(service.deleteFailed()).toBe(true);
      expect(service.recording()).toBe(false);
      TestBed.tick();
      expect(client.bound(RoomEvent.Timeline)).toBe(0);
      expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);

      await firstValueFrom(service.deleteAll());
      expect(service.deleteFailed()).toBe(false);
      expect(store.deleted).toBe(true);

      await firstValueFrom(service.stop());
    });

    it('stops recording at a hung write, and what queued behind it runs', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, service, client } = setup();
      await run();
      const put = vi.spyOn(store, 'put').mockImplementationOnce(never);

      client.live(message('$hung'));
      client.live(message('$queued'));
      const forgotten = firstValueFrom(service.forgetAccount(ME));
      await vi.advanceTimersByTimeAsync(LIMIT);
      await forgotten;

      expect(service.recording()).toBe(false);
      expect(put).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);
    });

    it('warns once when several steps hang', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, service } = setup();
      await run();
      vi.spyOn(store, 'clearAccount').mockImplementation(never);

      const one = expect(
        firstValueFrom(service.forgetAccount(ME)),
      ).rejects.toBeInstanceOf(TimeoutError);
      const two = expect(
        firstValueFrom(service.forgetAccount(ME)),
      ).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(2 * LIMIT);
      await Promise.all([one, two]);

      expect(warn).toHaveBeenCalledOnce();
    });

    it('a stop waits for a hung step only up to the limit', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { store, run, service, client } = setup();
      await run();
      vi.spyOn(store, 'put').mockImplementationOnce(never);
      client.live(message('$hung'));
      await vi.advanceTimersByTimeAsync(0);

      const stopped = vi.fn();
      service.stop().subscribe({ complete: stopped });
      await vi.advanceTimersByTimeAsync(LIMIT - 1);
      expect(stopped).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(stopped).toHaveBeenCalledOnce();
    });

    it('a step that hung in an earlier run does not stop the next one', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, client, service } = setup();
      const first = await run();
      vi.spyOn(store, 'put').mockImplementationOnce(never);
      client.live(message('$hung'));
      await vi.advanceTimersByTimeAsync(0);
      first.unsubscribe();

      await run();
      await vi.advanceTimersByTimeAsync(LIMIT);

      expect(service.recording()).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a write that fails after its run ended does not stop the next one', async () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, client, service } = setup();
      const first = await run();
      let fail: (error: Error) => void = () => undefined;
      vi.spyOn(store, 'put').mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );
      client.live(message('$late'));
      await new Promise((resolve) => setTimeout(resolve));
      first.unsubscribe();

      await run();
      fail(new Error('storage'));
      await flush();

      expect(service.recording()).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a new run gets past a hung step', async () => {
      vi.useFakeTimers();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { store, run, client } = setup();
      const first = await run();
      vi.spyOn(store, 'put').mockImplementationOnce(never);
      client.live(message('$hung'));
      await vi.advanceTimersByTimeAsync(0);
      first.unsubscribe();
      const sweep = vi.spyOn(store, 'keepOnlyAccounts');

      await run();
      expect(sweep).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(LIMIT);

      expect(sweep).toHaveBeenCalledOnce();
    });

    it('ignores a late answer from a timed-out write', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { store, run, service, client } = setup();
      await run();
      let fail: (error: Error) => void = () => undefined;
      vi.spyOn(store, 'put').mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );
      client.live(message('$hung'));
      await vi.advanceTimersByTimeAsync(LIMIT);
      warn.mockClear();

      fail(new Error('late'));
      await vi.advanceTimersByTimeAsync(0);

      expect(warn).not.toHaveBeenCalled();
      expect(service.recording()).toBe(false);
    });

    it('a hung registry read stops recording and a late answer sweeps nothing', async () => {
      vi.useFakeTimers();
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const registry = new Subject<{ userId: string }[]>();
      const { store, run, service } = setup({ registry });
      const sweep = vi.spyOn(store, 'keepOnlyAccounts');
      await store.put(ME, { eventId: '$a', roomId: '!r:hs', ts: TS }, TS);

      await run();
      await vi.advanceTimersByTimeAsync(LIMIT);
      expect(service.recording()).toBe(false);
      expect(warn).toHaveBeenCalledExactlyOnceWith(STOPPED);

      registry.next([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(sweep).not.toHaveBeenCalled();
      expect(store.rows(ME)).toHaveLength(1);
    });
  });

  it('is cold: nothing runs until subscribed', () => {
    const { client, store, service } = setup();
    const deleteAll = vi.spyOn(store, 'deleteAll');
    const put = vi.spyOn(store, 'put');

    service.run();
    service.stop();
    service.deleteAll();
    TestBed.tick();

    expect(client.on).not.toHaveBeenCalled();
    expect(deleteAll).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});
