// A real SDK client and Room in front of a fake homeserver, so the window is built from
// events the SDK mapped and decrypted the way history pages are, and never from the room's
// live timeline.
//
// What a detached event renders: body, sender name and avatar (from the room's current
// members), timestamp, and its undecryptable state. What it does not: reactions and edits
// (its relations are in no timeline set), a reply preview whose parent is not loaded, read
// receipts, and the display name of a sender who has left (the user id shows instead).
import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  EventTimeline,
  MatrixEvent,
  MatrixEventEvent,
  Room,
  createClient,
  type IRoomEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import { firstValueFrom, lastValueFrom, toArray } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { MediaPipeline } from '@trinity/data-access/media';
import { SystemLineSettingsService } from '@trinity/platform-native';
import {
  ConversationRuntime,
  type ConversationHandle,
} from './conversation-runtime.service';
import { projectMessage } from './project-message';
import {
  ConversationContextController,
  type ContextOutcome,
} from './conversation-context.controller';

const ME = '@me:hs';
const ALICE = '@alice:hs';
const ROOM = '!r:hs';

type Crypto = Parameters<MatrixEvent['attemptDecryption']>[0];

function encrypted(id: string, ts: number, sender = ALICE): IRoomEvent {
  return {
    event_id: id,
    room_id: ROOM,
    type: 'm.room.encrypted',
    sender,
    origin_server_ts: ts,
    content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'opaque' },
    unsigned: {},
  };
}

function text(id: string, ts: number, sender = ALICE): IRoomEvent {
  return {
    ...encrypted(id, ts, sender),
    type: 'm.room.message',
    content: { msgtype: 'm.text', body: `plain ${id}` },
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

const refusal = (status: number, errcode: string) => () =>
  json({ errcode, error: 'refused' }, status);

/** A response the test answers later. */
function held(): {
  answer: () => Promise<Response>;
  send: (body: unknown) => void;
} {
  let send!: (body: unknown) => void;
  const pending = new Promise<unknown>((resolve) => (send = resolve));
  return { answer: () => pending.then((body) => json(body)), send };
}

function setup() {
  /** Event ids this device has no key for, until a test hands one over. */
  const locked = new Set<string>();
  const crypto = {
    decryptEvent: async (event: MatrixEvent) => {
      if (locked.has(event.getId() ?? '')) throw new Error('no key');
      return {
        clearEvent: {
          type: 'm.room.message',
          content: { msgtype: 'm.text', body: `secret ${event.getId()}` },
        },
      };
    },
  } as unknown as Crypto;
  /** `/context` answers by event id; `/messages` by `<dir>:<from>`. */
  const contexts = new Map<string, () => Promise<Response>>();
  const pages = new Map<string, () => Promise<Response>>();
  const requests: string[] = [];
  const client: MatrixClient = createClient({
    baseUrl: 'https://hs',
    userId: ME,
    fetchFn: (input) => {
      const url = new URL(String(input));
      const context = /\/context\/([^/]+)$/.exec(url.pathname);
      const route = context
        ? contexts.get(decodeURIComponent(context[1]))
        : url.pathname.endsWith('/messages')
          ? pages.get(
              `${url.searchParams.get('dir')}:${url.searchParams.get('from')}`,
            )
          : undefined;
      requests.push(url.pathname + url.search);
      return route ? route() : refusal(404, 'M_UNRECOGNIZED')();
    },
  });
  /** Every event the client was asked to decrypt, by id, so a test can retry one. */
  const mapped = new Map<string, MatrixEvent>();
  // As the SDK does with a crypto backend: the mapper starts decryption, later calls share it.
  vi.spyOn(client, 'decryptEventIfNeeded').mockImplementation((event) => {
    mapped.set(event.getId() ?? '', event);
    if (event.shouldAttemptDecryption()) void event.attemptDecryption(crypto);
    return event.getDecryptionPromise() ?? Promise.resolve();
  });
  const room = new Room(ROOM, client, ME);
  room
    .getLiveTimeline()
    .getState(EventTimeline.FORWARDS)
    ?.setStateEvents([
      new MatrixEvent({
        event_id: '$alice-joined',
        room_id: ROOM,
        type: 'm.room.member',
        state_key: ALICE,
        sender: ALICE,
        content: { membership: 'join', displayname: 'Alice' },
      }),
    ]);
  client.store.storeRoom(room);
  const handle = (roomId: string, accountId = ME) =>
    ({ key: { accountId, roomId } }) as ConversationHandle;
  const focused = signal<ConversationHandle | null>(handle(ROOM));
  const signedIn = new Set([ME]);
  const showMembership = signal(true);
  TestBed.configureTestingModule({
    providers: [
      { provide: MediaPipeline, useValue: { present: vi.fn() } },
      { provide: ConversationRuntime, useValue: { focused } },
      {
        provide: MatrixClientService,
        useValue: {
          clientFor: (id: string) => (signedIn.has(id) ? client : null),
        },
      },
      {
        provide: SystemLineSettingsService,
        useValue: {
          showMembership,
          showProfile: signal(true),
          showRoomChanges: signal(true),
        },
      },
    ],
  });
  // Stands in for the view that builds it: the controller lives as long as this injector.
  const view = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const controller = runInInjectionContext(
    view,
    () => new ConversationContextController(),
  );
  return {
    view,
    handle,
    focused,
    signedIn,
    showMembership,
    client,
    room,
    crypto,
    locked,
    contexts,
    pages,
    requests,
    mapped,
    controller,
  };
}

type Setup = ReturnType<typeof setup>;

/** `$target` with `$b2, $b1` before it (oldest first) and `$a1, $a2` after it. */
function serveTarget(
  { contexts }: Setup,
  over: { target?: IRoomEvent; start?: string; end?: string } = {},
) {
  contexts.set('$target', () =>
    json({
      event: over.target ?? encrypted('$target', 10),
      // The server lists events_before newest first.
      events_before: [encrypted('$b1', 9), encrypted('$b2', 8)],
      events_after: [encrypted('$a1', 11), encrypted('$a2', 12)],
      start: over.start ?? 'start',
      end: over.end ?? 'end',
    }),
  );
}

const ids = (s: Setup) => s.controller.messages().map((m) => m.id);
const open = (s: Setup, eventId = '$target'): Promise<ContextOutcome> =>
  firstValueFrom(s.controller.open(eventId));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Withholds the key for `eventId`; the SDK warns about each failure it then meets. */
function lock(s: Setup, eventId: string): void {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  s.locked.add(eventId);
}

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

describe('a detached history event', () => {
  it('renders its body, sender and time without being in any timeline', async () => {
    const { client, room, crypto } = setup();
    const event = client.getEventMapper({
      preventReEmit: true,
      decrypt: false,
    })(encrypted('$old', 1234));
    await event.attemptDecryption(crypto);

    const view = projectMessage(client, room, event, null, true, {
      present: vi.fn(),
    });

    expect(room.findEventById('$old')).toBeUndefined();
    expect(view).toMatchObject({
      id: '$old',
      body: 'secret $old',
      senderId: ALICE,
      senderName: 'Alice',
      timestamp: 1234,
      decryptionFailed: false,
    });
  });
});

describe('ConversationContextController', () => {
  it('opens a message with the messages around it, oldest first', async () => {
    const s = setup();
    serveTarget(s);

    expect(await open(s)).toEqual({ kind: 'opened' });

    expect(ids(s)).toEqual(['$b2', '$b1', '$target', '$a1', '$a2']);
    expect(s.controller.messages()[2].body).toBe('secret $target');
    expect(s.controller.targetId()).toBe('$target');
    expect(s.controller.canLoadOlder()).toBe(true);
    expect(s.controller.canLoadNewer()).toBe(true);
    expect(s.controller.loading()).toBe(false);
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it.each([
    [404, 'M_NOT_FOUND', 'not-found'],
    [403, 'M_FORBIDDEN', 'forbidden'],
    [500, 'M_UNKNOWN', 'failed'],
  ] as const)(
    'maps a %i from the server to %s',
    async (status, errcode, kind) => {
      const s = setup();
      s.contexts.set('$target', refusal(status, errcode));

      expect(await open(s)).toEqual({ kind });
      expect(s.controller.messages()).toEqual([]);
      expect(s.controller.targetId()).toBeNull();
    },
  );

  it('fails when the events cannot be mapped', async () => {
    const s = setup();
    serveTarget(s);
    vi.spyOn(s.client, 'getEventMapper').mockReturnValue(() => {
      throw new Error('malformed');
    });

    expect(await open(s)).toEqual({ kind: 'failed' });
    expect(s.controller.loading()).toBe(false);
  });

  it('opens nothing for a target this device cannot decrypt', async () => {
    const s = setup();
    serveTarget(s);
    lock(s, '$target');

    expect(await open(s)).toEqual({ kind: 'unreadable' });
    expect(s.controller.messages()).toEqual([]);
    expect(s.controller.targetId()).toBeNull();
  });

  it('opens nothing for a deleted target', async () => {
    const s = setup();
    serveTarget(s, {
      target: {
        ...text('$target', 10),
        content: {},
        unsigned: { redacted_because: { type: 'm.room.redaction' } },
      } as IRoomEvent,
    });

    expect(await open(s)).toEqual({ kind: 'unreadable' });
    expect(s.controller.messages()).toEqual([]);
  });

  it('leaves out events that are not shown as messages', async () => {
    const s = setup();
    s.contexts.set('$target', () =>
      json({
        event: text('$target', 10),
        events_before: [
          {
            ...text('$reaction', 9),
            type: 'm.reaction',
            content: {
              'm.relates_to': {
                rel_type: 'm.annotation',
                event_id: '$target',
                key: '👍',
              },
            },
          },
        ],
        events_after: [],
      }),
    );

    await open(s);

    expect(ids(s)).toEqual(['$target']);
  });

  it('leaves out edits, thread replies and removed reactions, as the room does', async () => {
    const s = setup();
    const relatesTo = (relation: Record<string, unknown>) => ({
      msgtype: 'm.text',
      body: '* new text',
      'm.relates_to': relation,
    });
    s.contexts.set('$target', () =>
      json({
        event: text('$target', 10),
        events_before: [
          {
            ...text('$edit', 9),
            content: {
              ...relatesTo({ rel_type: 'm.replace', event_id: '$target' }),
              'm.new_content': { msgtype: 'm.text', body: 'new text' },
            },
          },
          {
            ...text('$thread-reply', 8),
            content: relatesTo({ rel_type: 'm.thread', event_id: '$root' }),
          },
          {
            ...text('$removed-reaction', 7),
            type: 'm.reaction',
            content: {},
            unsigned: {
              redacted_because: {
                event_id: '$redaction',
                type: 'm.room.redaction',
                sender: ALICE,
                origin_server_ts: 8,
                content: {},
                redacts: '$removed-reaction',
              },
            },
          },
        ],
        events_after: [],
      }),
    );

    await open(s);

    expect(ids(s)).toEqual(['$target']);
  });

  it('pages older messages in front from the start token until none are left', async () => {
    const s = setup();
    serveTarget(s);
    s.pages.set('b:start', () =>
      json({ chunk: [encrypted('$o1', 7), encrypted('$o2', 6)], end: 'older' }),
    );
    s.pages.set('b:older', () => json({ chunk: [], end: 'older' }));
    await open(s);

    await lastValueFrom(s.controller.loadOlder(), { defaultValue: undefined });

    expect(ids(s)).toEqual([
      '$o2',
      '$o1',
      '$b2',
      '$b1',
      '$target',
      '$a1',
      '$a2',
    ]);
    expect(s.controller.canLoadOlder()).toBe(true);
    expect(s.requests.at(-1)).toContain('limit=100');

    await lastValueFrom(s.controller.loadOlder(), { defaultValue: undefined });

    expect(s.controller.canLoadOlder()).toBe(false);
    expect(s.room.getLiveTimeline().getEvents()).toHaveLength(0);
  });

  it('pages newer messages behind from the end token until none are left', async () => {
    const s = setup();
    serveTarget(s);
    s.pages.set('f:end', () =>
      json({ chunk: [encrypted('$n1', 13), encrypted('$n2', 14)] }),
    );
    await open(s);

    await lastValueFrom(s.controller.loadNewer(), { defaultValue: undefined });

    expect(ids(s)).toEqual([
      '$b2',
      '$b1',
      '$target',
      '$a1',
      '$a2',
      '$n1',
      '$n2',
    ]);
    expect(s.controller.canLoadNewer()).toBe(false);
    expect(s.controller.canLoadOlder()).toBe(true);
  });

  it('loads one page at a time', async () => {
    const s = setup();
    serveTarget(s);
    const page = held();
    s.pages.set('b:start', page.answer);
    await open(s);

    const first = lastValueFrom(s.controller.loadOlder(), {
      defaultValue: undefined,
    });
    await settle();
    expect(s.controller.loading()).toBe(true);
    await lastValueFrom(s.controller.loadOlder(), { defaultValue: undefined });
    page.send({ chunk: [encrypted('$o1', 7)], end: 'older' });
    await first;

    expect(s.requests.filter((r) => r.includes('/messages'))).toHaveLength(1);
    expect(s.controller.loading()).toBe(false);
  });

  it('empties the window on close', async () => {
    const s = setup();
    serveTarget(s);
    await open(s);

    s.controller.close();

    expect(s.controller.messages()).toEqual([]);
    expect(s.controller.targetId()).toBeNull();
    expect(s.controller.canLoadOlder()).toBe(false);
    expect(s.controller.canLoadNewer()).toBe(false);
  });

  it('empties the window and stops following decryptions when its view goes', async () => {
    const s = setup();
    serveTarget(s);
    lock(s, '$a1');
    await open(s);
    const event = s.mapped.get('$a1');

    s.view.destroy();

    expect(s.controller.messages()).toEqual([]);
    expect(event?.listenerCount(MatrixEventEvent.Decrypted)).toBe(0);
  });

  it('empties the window when another room takes focus, and drops its late page', async () => {
    const s = setup();
    serveTarget(s);
    const page = held();
    s.pages.set('b:start', page.answer);
    await open(s);
    const loading = lastValueFrom(s.controller.loadOlder(), {
      defaultValue: undefined,
    });
    await settle();

    s.focused.set(s.handle('!other:hs'));
    page.send({ chunk: [encrypted('$o1', 7)], end: 'older' });
    await loading;
    expect(ids(s)).not.toContain('$o1');
    TestBed.tick();

    expect(s.controller.messages()).toEqual([]);
    expect(s.controller.targetId()).toBeNull();
    expect(s.controller.loading()).toBe(false);
  });

  it('empties the window when the same room of another account takes focus', async () => {
    const s = setup();
    serveTarget(s);
    await open(s);

    s.focused.set(s.handle(ROOM, '@other:hs'));
    TestBed.tick();

    expect(s.controller.messages()).toEqual([]);
  });

  it('drops an open that lands after sign-out or account removal', async () => {
    const s = setup();
    const slow = held();
    s.contexts.set('$target', slow.answer);

    const first = lastValueFrom(s.controller.open('$target').pipe(toArray()));
    await settle();
    // Both retire the account's Conversations, so none is focused.
    s.focused.set(null);
    s.signedIn.delete(ME);
    slow.send({ event: encrypted('$target', 10) });

    expect(await first).toEqual([]);
    TestBed.tick();
    expect(s.controller.messages()).toEqual([]);
    expect(s.controller.loading()).toBe(false);
    expect(await open(s)).toEqual({ kind: 'failed' });
  });

  it('leaves out the system lines the user hid in the room', async () => {
    const s = setup();
    s.contexts.set('$target', () =>
      json({
        event: text('$target', 10),
        events_before: [
          {
            ...text('$bob-joined', 9),
            type: 'm.room.member',
            state_key: '@bob:hs',
            sender: '@bob:hs',
            content: { membership: 'join', displayname: 'Bob' },
          },
        ],
        events_after: [],
      }),
    );
    await open(s);
    expect(ids(s)).toEqual(['$bob-joined', '$target']);

    s.showMembership.set(false);

    expect(ids(s)).toEqual(['$target']);
  });

  it('drops a page that lands after close', async () => {
    const s = setup();
    serveTarget(s);
    const page = held();
    s.pages.set('b:start', page.answer);
    await open(s);

    const loading = lastValueFrom(s.controller.loadOlder(), {
      defaultValue: undefined,
    });
    await settle();
    s.controller.close();
    page.send({ chunk: [encrypted('$o1', 7)], end: 'older' });
    await loading;

    expect(s.controller.messages()).toEqual([]);
    expect(s.controller.loading()).toBe(false);
  });

  it('drops a page that lands after another message was opened', async () => {
    const s = setup();
    serveTarget(s);
    s.contexts.set('$other', () =>
      json({
        event: encrypted('$other', 50),
        events_before: [],
        events_after: [],
      }),
    );
    const page = held();
    s.pages.set('b:start', page.answer);
    await open(s);

    const loading = lastValueFrom(s.controller.loadOlder(), {
      defaultValue: undefined,
    });
    await settle();
    await open(s, '$other');
    page.send({ chunk: [encrypted('$o1', 7)], end: 'older' });
    await loading;

    expect(ids(s)).toEqual(['$other']);
    expect(s.controller.targetId()).toBe('$other');
    expect(s.controller.loading()).toBe(false);
  });

  it('drops an open that another open replaced', async () => {
    const s = setup();
    const slow = held();
    s.contexts.set('$target', slow.answer);
    s.contexts.set('$other', () =>
      json({
        event: encrypted('$other', 50),
        events_before: [],
        events_after: [],
      }),
    );

    const first = lastValueFrom(s.controller.open('$target').pipe(toArray()));
    await settle();
    await open(s, '$other');
    slow.send({ event: encrypted('$target', 10) });

    expect(await first).toEqual([]);
    expect(ids(s)).toEqual(['$other']);
  });

  it('shows an undecryptable neighbour as such until its key arrives', async () => {
    const s = setup();
    serveTarget(s);
    lock(s, '$a1');
    await open(s);

    const before = s.controller.messages()[3];
    expect(before.id).toBe('$a1');
    expect(before.decryptionFailed).toBe(true);
    expect(before.undecryptable).not.toBeNull();

    s.locked.delete('$a1');
    await s.mapped.get('$a1')?.attemptDecryption(s.crypto, { isRetry: true });

    const after = s.controller.messages()[3];
    expect(after.decryptionFailed).toBe(false);
    expect(after.body).toBe('secret $a1');
  });

  it('stops following a closed window’s decryptions', async () => {
    const s = setup();
    serveTarget(s);
    lock(s, '$a1');
    await open(s);
    const event = s.mapped.get('$a1');
    s.controller.close();

    expect(event?.listenerCount(MatrixEventEvent.Decrypted)).toBe(0);
  });
});
