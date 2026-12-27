// The warning mark a message carries on its timeline row, checked on every other view that
// shows its text. Real: the SDK client, Room, events and threads, and Trinity's services.
// Stand-ins: the homeserver, decryption and the crypto engine's answer about each event.
import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  EventTimeline,
  FeatureSupport,
  MatrixEvent,
  Room,
  Thread,
  createClient,
  type IRoomEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
  type EventEncryptionInfo,
} from 'matrix-js-sdk/lib/crypto-api';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, lastValueFrom, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ImagePackEditorService,
  MediaPipeline,
  MediaService,
} from '@trinity/data-access/media';
import {
  DraftStoreService,
  SystemLineSettingsService,
} from '@trinity/platform-native';
import { PREFERENCE_STORAGE_ADAPTER } from '@trinity/runtime/preferences';
import { ConversationContextController } from './conversation-context.controller';
import { exportHistory, type ExportStep } from './conversation-export';
import { exportAsJson, exportAsText } from './conversation-export-format';
import { CONVERSATION_MESSAGE_ADAPTER } from './conversation-message-adapter.service';
import {
  CONVERSATION_PIN_POLICY,
  ConversationPinsController,
} from './conversation-pins.controller';
import {
  ConversationRuntime,
  type ConversationHandle,
} from './conversation-runtime.service';
import { ConversationSearchController } from './conversation-search.service';
import { EditHistoryService } from './edit-history.service';
import { ThreadsService } from './threads.service';
import { TimelineService } from './timeline.service';

const ME = '@me:hs';
const BOB = '@bob:hs';
const ROOM = '!r:hs';
const KEY = { accountId: ME, roomId: ROOM };
/** When the Room turned encryption on; every message below is later. */
const ENCRYPTED_AT = 1_000;

const NONE: EventEncryptionInfo = {
  shieldColour: EventShieldColour.NONE,
  shieldReason: null,
};
/** The engine's answer for a message from a device its owner has not signed. */
const RED: EventEncryptionInfo = {
  shieldColour: EventShieldColour.RED,
  shieldReason: EventShieldReason.UNSIGNED_DEVICE,
};
/** The engine's answer for a message whose key did not come straight from the sender. */
const GREY: EventEncryptionInfo = {
  shieldColour: EventShieldColour.GREY,
  shieldReason: EventShieldReason.AUTHENTICITY_NOT_GUARANTEED,
};

type Wire = IRoomEvent;
type Relation = Record<string, unknown>;

/** What the stand-ins know of one message. */
interface Message {
  readonly wire: Wire;
  /** What it decrypts to; absent for a message that arrived unencrypted. */
  readonly clear?: { type: string; content: Record<string, unknown> };
  readonly engine: EventEncryptionInfo;
}

function encrypted(
  id: string,
  ts: number,
  body: string,
  engine: EventEncryptionInfo,
  over: { sender?: string; relation?: Relation; newBody?: string } = {},
): Message {
  return {
    wire: {
      event_id: id,
      room_id: ROOM,
      type: 'm.room.encrypted',
      sender: over.sender ?? BOB,
      origin_server_ts: ts,
      content: {
        algorithm: 'm.megolm.v1.aes-sha2',
        ciphertext: 'opaque',
        // The spec keeps relations outside the ciphertext.
        ...(over.relation ? { 'm.relates_to': over.relation } : {}),
      },
      unsigned: {},
    },
    clear: {
      type: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body,
        ...(over.newBody
          ? { 'm.new_content': { msgtype: 'm.text', body: over.newBody } }
          : {}),
      },
    },
    engine,
  };
}

function unencrypted(id: string, ts: number, body: string): Message {
  return {
    wire: {
      event_id: id,
      room_id: ROOM,
      type: 'm.room.message',
      sender: BOB,
      origin_server_ts: ts,
      content: { msgtype: 'm.text', body },
      unsigned: {},
    },
    engine: NONE,
  };
}

const reply = (id: string): Relation => ({ 'm.in_reply_to': { event_id: id } });

/** In the Room's loaded history. */
const LOADED = {
  ok: encrypted('$ok', 2_000, 'the account number has not changed', NONE),
  red: encrypted('$red', 2_100, 'use the new account number 4471', RED),
  grey: encrypted('$grey', 2_200, 'account number as before', GREY),
  clear: unencrypted('$clear', 2_300, 'account number 9920 please'),
  quotesRed: encrypted('$quotes-red', 2_400, 'will do', NONE, {
    sender: ME,
    relation: reply('$red'),
  }),
  quotesGrey: encrypted('$quotes-grey', 2_500, 'fine', NONE, {
    sender: ME,
    relation: reply('$grey'),
  }),
  quotesClear: encrypted('$quotes-clear', 2_600, 'really?', NONE, {
    sender: ME,
    relation: reply('$clear'),
  }),
  edited: encrypted('$edited', 2_700, 'account number 1111', NONE),
  editRed: encrypted('$edit-red', 2_800, '* account number 6666', RED, {
    relation: { rel_type: 'm.replace', event_id: '$edited' },
    newBody: 'account number 6666',
  }),
  root: encrypted('$root', 2_900, 'thread about the account', NONE),
} as const;

/** A reply in the thread under `$root`: it is shown in the thread panel, not the Room. */
const THREAD_REPLY = encrypted(
  '$t-red',
  3_000,
  'account number 7777, said in the thread',
  RED,
  {
    relation: {
      rel_type: 'm.thread',
      event_id: '$root',
      is_falling_back: true,
      'm.in_reply_to': { event_id: '$root' },
    },
  },
);

/** Older than the loaded history: only the homeserver has them. */
const FAR = {
  ok: encrypted('$far-ok', 1_050, 'old account number 0000', NONE),
  red: encrypted('$far-red', 1_100, 'old account number 3333', RED),
  grey: encrypted('$far-grey', 1_200, 'old account number 2222', GREY),
  clear: unencrypted('$far-clear', 1_300, 'old account number 5555'),
} as const;

const ALL: readonly Message[] = [
  ...Object.values(LOADED),
  THREAD_REPLY,
  ...Object.values(FAR),
];
const BY_ID = new Map(ALL.map((m) => [m.wire.event_id, m]));

const PINNED = [
  '$red',
  '$grey',
  '$clear',
  '$far-red',
  '$far-grey',
  '$far-clear',
];

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

function state(
  type: string,
  stateKey: string,
  content: Record<string, unknown>,
  ts = 1,
): MatrixEvent {
  return new MatrixEvent({
    event_id: `$state-${type}-${stateKey}`,
    room_id: ROOM,
    type,
    state_key: stateKey,
    sender: stateKey || BOB,
    origin_server_ts: ts,
    content,
  });
}

/** What the timeline, or any other surface, shows as a message's mark. */
const level = (shield: { level: string } | null | undefined): string =>
  shield?.level ?? 'none';

async function scene() {
  Thread.setServerSideSupport(FeatureSupport.Stable);
  const far = Object.values(FAR).map((m) => m.wire);
  const client: MatrixClient = createClient({
    baseUrl: 'https://hs',
    userId: ME,
    fetchFn: (input) => {
      const url = new URL(String(input));
      const path = decodeURIComponent(url.pathname);
      const one = /\/rooms\/[^/]+\/event\/(.+)$/.exec(path);
      if (one) {
        const found = BY_ID.get(one[1]);
        return found
          ? json(found.wire)
          : json({ errcode: 'M_NOT_FOUND', error: 'no' }, 404);
      }
      const context = /\/rooms\/[^/]+\/context\/(.+)$/.exec(path);
      if (context) {
        const at = far.findIndex((event) => event.event_id === context[1]);
        if (at < 0) return json({ errcode: 'M_NOT_FOUND', error: 'no' }, 404);
        return json({
          event: far[at],
          // The server lists events_before newest first.
          events_before: far.slice(0, at).reverse(),
          events_after: far.slice(at + 1),
        });
      }
      if (path.endsWith('/messages')) {
        // One backward page holding everything older than the loaded history.
        return json({ chunk: [...far].reverse(), start: 't0' });
      }
      const relations = /\/rooms\/[^/]+\/relations\/([^/]+)\/([^/]+)/.exec(
        path,
      );
      if (relations) {
        return json({
          chunk:
            relations[1] === '$edited' && relations[2] === 'm.replace'
              ? [LOADED.editRed.wire]
              : [],
        });
      }
      return json({ errcode: 'M_UNRECOGNIZED', error: 'no' }, 404);
    },
  });
  type Crypto = Parameters<MatrixEvent['attemptDecryption']>[0];
  const decryptor = {
    decryptEvent: async (event: MatrixEvent) => {
      const known = BY_ID.get(event.getId() ?? '');
      if (!known?.clear) throw new Error('no key');
      return { clearEvent: known.clear };
    },
  } as unknown as Crypto;
  // As the SDK does with a crypto backend: the mapper starts decryption, later calls share it.
  vi.spyOn(client, 'decryptEventIfNeeded').mockImplementation((event) => {
    if (event.shouldAttemptDecryption())
      void event.attemptDecryption(decryptor);
    return event.getDecryptionPromise() ?? Promise.resolve();
  });
  const getEncryptionInfoForEvent = vi.fn(
    async (event: MatrixEvent): Promise<EventEncryptionInfo | null> =>
      event.getClearContent()
        ? (BY_ID.get(event.getId() ?? '')?.engine ?? NONE)
        : null,
  );
  vi.spyOn(client, 'getCrypto').mockReturnValue({
    getEncryptionInfoForEvent,
    isEncryptionEnabledInRoom: () => Promise.resolve(true),
  } as never);
  // `threadSupport` is a startClient option; the client is never started here.
  vi.spyOn(client, 'supportsThreads').mockReturnValue(true);

  const room = new Room(ROOM, client, ME);
  room
    .getLiveTimeline()
    .getState(EventTimeline.FORWARDS)
    ?.setStateEvents([
      state('m.room.member', BOB, { membership: 'join', displayname: 'Bob' }),
      state('m.room.member', ME, { membership: 'join', displayname: 'Me' }),
      state(
        'm.room.encryption',
        '',
        { algorithm: 'm.megolm.v1.aes-sha2' },
        ENCRYPTED_AT,
      ),
      state('m.room.pinned_events', '', { pinned: PINNED }),
    ]);
  client.store.storeRoom(room);
  room.getLiveTimeline().setPaginationToken('t0', EventTimeline.BACKWARDS);

  const map = client.getEventMapper({ decrypt: false });
  const add = async (messages: readonly Message[]): Promise<MatrixEvent[]> => {
    const events = messages.map((m) => map(m.wire));
    await Promise.all(
      events.map((e) =>
        e.isEncrypted() ? e.attemptDecryption(decryptor) : undefined,
      ),
    );
    await room.addLiveEvents(events, { addToState: false });
    return events;
  };
  const loaded = await add(Object.values(LOADED));
  const root = loaded.find((e) => e.getId() === '$root') as MatrixEvent;
  const thread = room.createThread('$root', root, [], false);
  await vi.waitFor(() => expect(thread.initialEventsFetched).toBe(true));
  await add([THREAD_REPLY]);

  const handle = { key: KEY } as ConversationHandle;
  TestBed.configureTestingModule({
    providers: [
      TimelineService,
      ThreadsService,
      ConversationPinsController,
      {
        provide: CONVERSATION_PIN_POLICY,
        useValue: {
          canMutate: () => true,
          authorize: () => ({ kind: 'allowed' }),
        },
      },
      MockProvider(MatrixClientService, {
        isInitialized: true,
        instance: client,
        clientFor: () => client,
      } as Partial<MatrixClientService>),
      { provide: MediaPipeline, useValue: { present: vi.fn() } },
      MockProvider(MediaService),
      MockProvider(ImagePackEditorService, {
        emoticons: signal(new Map<string, string>()),
      }),
      {
        provide: DraftStoreService,
        useValue: { holdWaiting: vi.fn(), releaseWaiting: vi.fn() },
      },
      {
        provide: SystemLineSettingsService,
        useValue: {
          showMembership: signal(true),
          showProfile: signal(true),
          showRoomChanges: signal(true),
        },
      },
      {
        provide: CONVERSATION_MESSAGE_ADAPTER,
        useValue: {
          acknowledge: () => of({ kind: 'applied' }),
          flushReceipts: () => undefined,
        },
      },
      { provide: ConversationRuntime, useValue: { focused: signal(handle) } },
      {
        provide: PREFERENCE_STORAGE_ADAPTER,
        useValue: {
          read: () => of({ kind: 'missing' }),
          write: () => of({ kind: 'completed' }),
        },
      },
    ],
  });

  const timeline = TestBed.inject(TimelineService);
  timeline.open(ROOM, client);
  const row = (id: string) => timeline.messages().find((m) => m.id === id);
  // The timeline's own rows, once the engine has answered for each: the baseline.
  await vi.waitFor(() => {
    expect(level(row('$red')?.shield)).toBe('red');
    expect(level(row('$grey')?.shield)).toBe('grey');
    expect(level(row('$edited')?.shield)).toBe('red');
  });
  return { client, room, timeline, row, getEncryptionInfoForEvent };
}

type Scene = Awaited<ReturnType<typeof scene>>;

describe('the mark a message carries outside its timeline row', () => {
  let s: Scene;

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    s = await scene();
  });

  afterEach(() => {
    Thread.setServerSideSupport(FeatureSupport.None);
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('the timeline rows carry red, grey and "Not encrypted"', () => {
    expect({
      ok: level(s.row('$ok')?.shield),
      red: level(s.row('$red')?.shield),
      grey: level(s.row('$grey')?.shield),
      clear: level(s.row('$clear')?.shield),
      editedByUnsignedDevice: level(s.row('$edited')?.shield),
      editedText: s.row('$edited')?.body,
    }).toEqual({
      ok: 'none',
      red: 'red',
      grey: 'grey',
      clear: 'unencrypted',
      editedByUnsignedDevice: 'red',
      editedText: 'account number 6666',
    });
    expect(s.row('$red')?.shield?.reasonKey).toBe(
      'timeline.shield.unsignedDevice.reason',
    );
  });

  it('pinned messages: each pin carries the mark of its timeline row', async () => {
    const pins = TestBed.inject(ConversationPinsController);
    pins.attach(KEY, s.client);
    await vi.waitFor(() =>
      expect(pins.messages().every((p) => p.status === 'loaded')).toBe(true),
    );

    expect(
      Object.fromEntries(
        pins.messages().map((p) => [p.id, `${level(p.shield)} | ${p.body}`]),
      ),
    ).toEqual({
      $red: 'red | use the new account number 4471',
      $grey: 'grey | account number as before',
      $clear: 'unencrypted | account number 9920 please',
      '$far-red': 'red | old account number 3333',
      '$far-grey': 'grey | old account number 2222',
      '$far-clear': 'unencrypted | old account number 5555',
    });
  });

  it('search of loaded messages: each hit carries the mark of its timeline row', () => {
    const search = TestBed.runInInjectionContext(
      () => new ConversationSearchController(),
    );
    search.attach(KEY, s.client);

    const marks = Object.fromEntries(
      search
        .searchLoaded('account number')
        .hits.filter((hit) => ['$red', '$grey', '$clear'].includes(hit.eventId))
        .map((hit) => [hit.eventId, level(hit.shield)]),
    );

    expect(marks).toEqual({
      $red: 'red',
      $grey: 'grey',
      $clear: 'unencrypted',
    });
  });

  it('homeserver search: a hit in an encrypted room is marked, whatever type the server gives it', async () => {
    const lobby = new Room('!lobby:hs', s.client, ME);
    // Its state does not say it is encrypted; only the crypto store does.
    const storeOnly = new Room('!store-only:hs', s.client, ME);
    s.client.store.storeRoom(lobby);
    s.client.store.storeRoom(storeOnly);
    vi.mocked(s.client.getCrypto).mockReturnValue({
      isEncryptionEnabledInRoom: (id: string) =>
        Promise.resolve(id !== '!lobby:hs'),
    } as never);
    const found = (
      event_id: string,
      room_id: string,
      over: Partial<IRoomEvent> = {},
    ) => ({
      rank: 1,
      context: { events_before: [], events_after: [], profile_info: {} },
      result: {
        ...unencrypted(event_id, 3_000, 'account number').wire,
        room_id,
        ...over,
      },
    });
    vi.spyOn(s.client, 'search').mockResolvedValue({
      search_categories: {
        room_events: {
          results: [
            found('$lobby', '!lobby:hs'),
            found('$new', ROOM),
            found('$old', ROOM, { origin_server_ts: ENCRYPTED_AT - 1 }),
            found('$typed', ROOM, { type: 'm.room.encrypted' }),
            found('$store-only', '!store-only:hs'),
            found('$unheld', '!unheld:hs'),
          ],
        },
      },
    } as never);
    const search = TestBed.runInInjectionContext(
      () => new ConversationSearchController(),
    );
    search.attach({ accountId: ME, roomId: '!lobby:hs' }, s.client);

    const { hits } = await firstValueFrom(
      search.searchServer('account', undefined, { scope: 'all-rooms' }),
    );

    expect(
      Object.fromEntries(hits.map((hit) => [hit.eventId, level(hit.shield)])),
    ).toEqual({
      $lobby: 'none',
      $new: 'unencrypted',
      // Its place in the room is not loaded, and its date proves nothing.
      $old: 'unencrypted',
      $typed: 'unencrypted',
      '$store-only': 'unencrypted',
      // This device knows nothing of the room, so there is nothing to compare with.
      $unheld: 'none',
    });
  });

  it('"Search older messages": each hit carries the mark its timeline row would', async () => {
    const search = TestBed.runInInjectionContext(
      () => new ConversationSearchController(),
    );
    search.attach(KEY, s.client);
    search.startOlderSearch();
    await vi.waitFor(() =>
      expect(search.searchOlder('old account').state).toBe('done'),
    );

    const marks = Object.fromEntries(
      search
        .searchOlder('old account')
        .hits.map((hit) => [hit.eventId, level(hit.shield)]),
    );

    expect(marks).toEqual({
      '$far-ok': 'none',
      '$far-red': 'red',
      '$far-grey': 'grey',
      '$far-clear': 'unencrypted',
    });
  });

  it('a reply: the quoted message carries the mark of its own row', () => {
    const quote = (id: string) => {
      const replyTo = s.row(id)?.replyTo;
      return `${level(replyTo?.shield)} | ${replyTo?.senderName}: ${replyTo?.body}`;
    };

    expect({
      quotesRed: quote('$quotes-red'),
      quotesGrey: quote('$quotes-grey'),
      quotesClear: quote('$quotes-clear'),
      // The replying messages themselves are trusted: nothing else warns on the row.
      ownMarks: ['$quotes-red', '$quotes-grey', '$quotes-clear'].map((id) =>
        level(s.row(id)?.shield),
      ),
    }).toEqual({
      quotesRed: 'red | Bob: use the new account number 4471',
      quotesGrey: 'grey | Bob: account number as before',
      quotesClear: 'unencrypted | Bob: account number 9920 please',
      ownMarks: ['none', 'none', 'none'],
    });
  });

  it('edit history: the version sent from the unsigned device carries its mark', async () => {
    const history = await firstValueFrom(
      TestBed.inject(EditHistoryService).revisions(ROOM, '$edited'),
    );

    expect(
      history.revisions.map((r) => `${level(r.shield)} | ${r.body}`),
    ).toEqual(['none | account number 1111', 'red | account number 6666']);
  });

  it('a thread: the latest reply printed under the root in the Room carries the mark of its row in the thread', async () => {
    const threads = TestBed.inject(ThreadsService);
    threads.attach(KEY, s.client);
    threads.attachThreadRoot('$root');
    const inThread = () =>
      threads.threadMessages().find((m) => m.id === '$t-red');
    // The thread panel's own row is marked.
    await vi.waitFor(() => expect(level(inThread()?.shield)).toBe('red'));

    const summary = threads.summaries()['$root'];

    expect({
      text: `${summary?.latestReplySenderName}: ${summary?.latestReplyPreview}`,
      mark: level(summary?.latestReplyShield),
    }).toEqual({
      text: 'Bob: account number 7777, said in the thread',
      mark: 'red',
    });
  });

  it('"Message in context": each row carries the mark its timeline row would', async () => {
    const view = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    const context = runInInjectionContext(
      view,
      () => new ConversationContextController(),
    );

    expect(await firstValueFrom(context.open('$far-grey'))).toEqual({
      kind: 'opened',
    });
    // Give a resolver, if there were one, the time the timeline's needed.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(
      Object.fromEntries(
        context.messages().map((m) => [m.id, `${level(m.shield)} | ${m.body}`]),
      ),
    ).toEqual({
      '$far-ok': 'none | old account number 0000',
      '$far-red': 'red | old account number 3333',
      '$far-grey': 'grey | old account number 2222',
      '$far-clear': 'unencrypted | old account number 5555',
    });
  });

  it('export: the file tells a message that reached the encrypted Room unencrypted, or from an unsigned device, from any other', async () => {
    const done = (await lastValueFrom(
      exportHistory(s.client, s.room, { kind: 'all' }),
    )) as Extract<ExportStep, { kind: 'done' }>;
    const file = JSON.parse(
      exportAsJson(
        { id: ROOM, name: 'Bob', encrypted: true },
        done.messages,
        0,
      ),
    ) as {
      encrypted: boolean;
      messages: Record<string, unknown>[];
    };
    /** Everything the file says of a message except which one it is and its words. */
    const said = (id: string) => {
      const message = file.messages.find((m) => m['event_id'] === id) ?? {};
      return JSON.stringify({
        ...message,
        event_id: null,
        origin_server_ts: null,
        content: null,
      });
    };
    const text = exportAsText(done.messages, {
      redacted: '[deleted]',
      deletedEvent: '[deleted event]',
      undecryptable: '[undecryptable]',
      edited: '(edited)',
      warning: (reasonKey) => reasonKey,
    });

    expect(file.encrypted).toBe(true);
    expect(text).toContain(
      '[1970-01-01T00:00:01Z] @bob:hs (Bob): old account number 5555 [timeline.shield.unencrypted.reason]\n',
    );
    // Each must read differently from an ordinary message of the same sender.
    expect({
      unencryptedReadsAsOrdinary: said('$far-clear') === said('$far-ok'),
      unsignedDeviceReadsAsOrdinary: said('$far-red') === said('$far-ok'),
      whatTheFileSaysOfEach: said('$far-clear'),
    }).toEqual({
      unencryptedReadsAsOrdinary: false,
      unsignedDeviceReadsAsOrdinary: false,
      whatTheFileSaysOfEach: expect.any(String),
    });
  });
});
