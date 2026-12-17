// Shared setup for the TimelineService incremental-projection specs.
//
// timeline-incremental-projection.spec.ts and its bundled-edits spec drive a real SDK client
// and Room through the same fake homeserver.
import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import {
  Direction,
  MatrixEvent,
  Room,
  createClient,
  type IRoomEvent,
  type IStateEvent,
  type MatrixClient,
} from 'matrix-js-sdk';
import { vi } from 'vitest';
import { TimelineService } from './timeline.service';
import type { MessageView } from './message-presentation';
import { matrixProvider, mediaProvider } from './timeline.spec-harness';

type IMessagesResponse = Awaited<
  ReturnType<MatrixClient['createMessagesRequest']>
>;
type Crypto = Parameters<MatrixEvent['attemptDecryption']>[0];
export type Raw = Partial<IRoomEvent> & {
  state_key?: string;
  redacts?: string;
};

export const ME = '@me:hs';
export const ROOM = '!r:hs';
export const PAGE = 30;
export const T0 = 1_700_000_000_000;

/** `$<n>` is the room's n-th event; `b<n>` pages back from just before it. */
export const id = (n: number) => `$${n}`;
const before = (n: number) => `b${n}`;

function message(n: number, overrides: Raw = {}): IRoomEvent {
  return {
    event_id: id(n),
    room_id: ROOM,
    type: 'm.room.message',
    sender: '@a:hs',
    origin_server_ts: T0 + n * 1000,
    content: { msgtype: 'm.text', body: `message ${n}` },
    unsigned: {},
    ...overrides,
  };
}

/** A later event, one the server never held in its history. */
export function live(eventId: string, overrides: Raw = {}): IRoomEvent {
  return message(0, {
    event_id: eventId,
    origin_server_ts: T0 * 2,
    ...overrides,
  });
}

export function reply(n: number, to: number, overrides: Raw = {}): Raw {
  return {
    content: {
      msgtype: 'm.text',
      body: `reply ${n}`,
      'm.relates_to': { 'm.in_reply_to': { event_id: id(to) } },
    },
    ...overrides,
  };
}

export function member(
  userId: string,
  displayname: string,
  avatar_url?: string,
): IStateEvent {
  return {
    event_id: `$member-${userId}-${displayname}`,
    room_id: ROOM,
    type: 'm.room.member',
    state_key: userId,
    sender: userId,
    origin_server_ts: T0 * 2,
    content: { membership: 'join', displayname, avatar_url },
    unsigned: {},
  };
}

export function receipt(eventId: string, userId: string, ts = 1): MatrixEvent {
  return new MatrixEvent({
    type: 'm.receipt',
    room_id: ROOM,
    content: { [eventId]: { 'm.read': { [userId]: { ts } } } },
  });
}

export const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The slice of the crypto API that resolves shields. */
export interface ShieldProbe {
  getEncryptionInfoForEvent(event: MatrixEvent): Promise<unknown>;
  isEncryptionEnabledInRoom(roomId: string): Promise<boolean>;
}

/** A crypto API that vouches for every event: an encrypted edit shows once it is checked. */
export const TRUSTING: ShieldProbe = {
  getEncryptionInfoForEvent: () => Promise.resolve(null),
  isEncryptionEnabledInRoom: () => Promise.resolve(true),
};

export const ENCRYPTED: Raw = {
  type: 'm.room.encrypted',
  content: {
    algorithm: 'm.megolm.v1.aes-sha2',
    ciphertext: 'opaque',
    session_id: 's',
    sender_key: 'k',
    device_id: 'D',
  },
};

/** A crypto backend that answers each decryption the way `outcome` does. */
export function decryptor(outcome: () => Promise<unknown>): Crypto {
  return { decryptEvent: outcome } as unknown as Crypto;
}

/**
 * A real SDK client and Room in front of a homeserver holding `history` events, with the
 * newest `shown` already in the live timeline and the Conversation open on it.
 */
export async function openConversation(
  history: number,
  shown: number,
  overrides: Record<number, Raw> = {},
  options: { providers?: Provider[]; crypto?: ShieldProbe } = {},
) {
  const raw = (n: number) => message(n, overrides[n]);
  const client = createClient({
    baseUrl: 'https://hs',
    userId: ME,
    fetchFn: () => Promise.reject(new Error('no network in unit tests')),
  });
  vi.spyOn(client, 'supportsThreads').mockReturnValue(true);
  if (options.crypto) {
    vi.spyOn(client, 'getCrypto').mockReturnValue(
      options.crypto as unknown as ReturnType<MatrixClient['getCrypto']>,
    );
  }
  const room = new Room(ROOM, client, ME);
  vi.spyOn(client, 'getRoom').mockReturnValue(room);
  vi.spyOn(room, 'loadMembersIfNeeded').mockResolvedValue(true);
  // Decryption is the test's to drive (see `decryptor`), never the client's.
  vi.spyOn(client, 'decryptEventIfNeeded').mockResolvedValue();
  const mapper = client.getEventMapper({ decrypt: false });
  /** State the next page carries, as a lazy-loading server sends its senders' members. */
  const pageState: IStateEvent[] = [];
  vi.spyOn(client, 'createMessagesRequest').mockImplementation(
    async (_roomId, from, limit) => {
      const position = Number(String(from).slice(1));
      const oldest = Math.max(1, position - (limit ?? PAGE));
      const chunk: IRoomEvent[] = [];
      for (let n = position - 1; n >= oldest; n--) chunk.push(raw(n));
      const res: IMessagesResponse = {
        chunk,
        start: String(from),
        end: chunk.length === 0 || oldest === 1 ? undefined : before(oldest),
        state: pageState.splice(0),
      };
      return res;
    },
  );
  const first = history - shown + 1;
  room
    .getLiveTimeline()
    .setPaginationToken(first > 1 ? before(first) : null, Direction.Backward);
  const initial: MatrixEvent[] = [];
  for (let n = first; n <= history; n++) initial.push(mapper(raw(n)));
  await room.addLiveEvents(initial, { addToState: true });

  TestBed.configureTestingModule({
    providers: [
      TimelineService,
      matrixProvider(client),
      mediaProvider(),
      ...(options.providers ?? []),
    ],
  });
  const svc = TestBed.inject(TimelineService);
  svc.open(ROOM, client);

  const row = (eventId: string): MessageView | undefined =>
    svc.messages().find((m) => m.id === eventId);
  return {
    client,
    room,
    svc,
    row,
    pageState,
    event: (n: number | string) =>
      room.findEventById(typeof n === 'number' ? id(n) : n) as MatrixEvent,
    /** What a sync delivers: events appended to the live timeline. */
    receive: async (...events: (IRoomEvent | IStateEvent)[]) => {
      await room.addLiveEvents(events.map(mapper), { addToState: true });
      await settle();
    },
    pageBack: async () => {
      await firstValueFrom(svc.loadOlder());
      await settle();
    },
  };
}
