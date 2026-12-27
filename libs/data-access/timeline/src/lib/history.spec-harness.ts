// A real SDK client and Room in front of a fake homeserver, shared by the history page, scan
// and message context specs: events are mapped and decrypted by the SDK, as `/messages` and
// `/context` responses are in the app.
import {
  EventTimeline,
  MatrixEvent,
  Room,
  createClient,
  type IRoomEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import { vi } from 'vitest';

export const ME = '@me:hs';
export const ALICE = '@alice:hs';
export const ROOM = '!r:hs';

type Crypto = Parameters<MatrixEvent['attemptDecryption']>[0];

export interface Clear {
  readonly type: string;
  readonly content: Record<string, unknown>;
}

export function encrypted(
  id: string,
  ts: number,
  wire: Record<string, unknown> = {},
  sender = ALICE,
): IRoomEvent {
  return {
    event_id: id,
    room_id: ROOM,
    type: 'm.room.encrypted',
    sender,
    origin_server_ts: ts,
    content: {
      algorithm: 'm.megolm.v1.aes-sha2',
      ciphertext: 'opaque',
      ...wire,
    },
    unsigned: {},
  };
}

export function text(id: string, ts: number, sender = ALICE): IRoomEvent {
  return {
    ...encrypted(id, ts, {}, sender),
    type: 'm.room.message',
    content: { msgtype: 'm.text', body: `plain ${id}` },
  };
}

export function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

export const refusal = (status: number, errcode: string) => () =>
  json({ errcode, error: 'refused' }, status);

/** A `/messages` answer: `chunk` newest first, as the server lists a backward page. */
export const page =
  (chunk: readonly IRoomEvent[], end?: string) => (): Promise<Response> =>
    json({ chunk, start: 'x', ...(end ? { end } : {}) });

/** A response the test answers later. */
export function held(): {
  answer: () => Promise<Response>;
  send: (body: unknown) => void;
} {
  let send!: (body: unknown) => void;
  const pending = new Promise<unknown>((resolve) => (send = resolve));
  return { answer: () => pending.then((body) => json(body)), send };
}

export const settle = (): Promise<unknown> =>
  new Promise((resolve) => setTimeout(resolve, 0));

export function historyServer() {
  /** Event ids this device has no key for, until a test hands one over. */
  const locked = new Set<string>();
  /** Decrypted content by event id; `secret <id>` when absent. */
  const clear = new Map<string, Clear>();
  /** Event ids whose decryption takes a task, as a real one may. */
  const slow = new Set<string>();
  const crypto = {
    decryptEvent: async (event: MatrixEvent) => {
      const id = event.getId() ?? '';
      if (slow.has(id)) await settle();
      if (locked.has(id)) throw new Error('no key');
      return {
        clearEvent: clear.get(id) ?? {
          type: 'm.room.message',
          content: { msgtype: 'm.text', body: `secret ${id}` },
        },
      };
    },
  } as unknown as Crypto;
  /** `/event` and `/context` answers by event id; `/messages` by `<dir>:<from>`. */
  const events = new Map<string, () => Promise<Response>>();
  const contexts = new Map<string, () => Promise<Response>>();
  /** `/relations` answers by event id: its edits, newest first. None when absent. */
  const relations = new Map<string, () => Promise<Response>>();
  const pages = new Map<string, () => Promise<Response>>();
  /** Path and query of every request, in order. */
  const requests: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const client: MatrixClient = createClient({
    baseUrl: 'https://hs',
    userId: ME,
    fetchFn: async (input) => {
      const url = new URL(String(input));
      const context = /\/context\/([^/]+)$/.exec(url.pathname);
      const event = /\/event\/([^/]+)$/.exec(url.pathname);
      const relation = /\/relations\/([^/]+)\/m\.replace$/.exec(url.pathname);
      const route = relation
        ? (relations.get(decodeURIComponent(relation[1])) ?? page([]))
        : context
          ? contexts.get(decodeURIComponent(context[1]))
          : event
            ? events.get(decodeURIComponent(event[1]))
            : url.pathname.endsWith('/messages')
              ? pages.get(
                  `${url.searchParams.get('dir')}:${url.searchParams.get('from')}`,
                )
              : undefined;
      requests.push(url.pathname + url.search);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await (route ? route() : refusal(404, 'M_UNRECOGNIZED')());
      } finally {
        inFlight--;
      }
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
  room.getLiveTimeline().setPaginationToken('t0', EventTimeline.BACKWARDS);
  return {
    client,
    room,
    crypto,
    locked,
    clear,
    slow,
    events,
    contexts,
    relations,
    pages,
    requests,
    /** The `from` token of every backward `/messages` request, in order. */
    backwardFroms: () =>
      requests
        .map((request) => new URL(request, 'https://hs').searchParams)
        .filter((query) => query.get('dir') === 'b')
        .map((query) => query.get('from')),
    mapped,
    maxInFlight: () => maxInFlight,
  };
}

export type HistoryServer = ReturnType<typeof historyServer>;

/** Withholds the key for `eventId`; the SDK warns about each failure it then meets. */
export function lock(s: Pick<HistoryServer, 'locked'>, eventId: string): void {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  s.locked.add(eventId);
}

/** Hands over the key for `eventId` and retries it, as the crypto backend does. */
export async function unlock(s: HistoryServer, eventId: string): Promise<void> {
  s.locked.delete(eventId);
  await s.mapped.get(eventId)?.attemptDecryption(s.crypto, { isRetry: true });
}

/** Puts events in the room's live timeline, as sync would. */
export async function loadIntoRoom(
  s: HistoryServer,
  events: readonly IRoomEvent[],
): Promise<void> {
  await s.room.addLiveEvents(
    events.map((event) => new MatrixEvent(event)),
    { addToState: false },
  );
}

export function edit(
  id: string,
  ts: number,
  targetId: string,
  body: string,
  sender = ALICE,
): { wire: IRoomEvent; clear: Clear } {
  return {
    wire: encrypted(
      id,
      ts,
      { 'm.relates_to': { rel_type: 'm.replace', event_id: targetId } },
      sender,
    ),
    clear: {
      type: 'm.room.message',
      content: {
        msgtype: 'm.text',
        body: `* ${body}`,
        'm.new_content': { msgtype: 'm.text', body },
      },
    },
  };
}
