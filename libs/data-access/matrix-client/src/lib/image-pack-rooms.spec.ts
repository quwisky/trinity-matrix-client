import { createClient, type MatrixClient } from 'matrix-js-sdk';
import { logger } from 'matrix-js-sdk/lib/logger';
import type {
  MSC3575RoomData,
  MSC3575SlidingSyncRequest,
  MSC3575SlidingSyncResponse,
} from 'matrix-js-sdk/lib/sliding-sync';
import { SlidingSyncSdk } from 'matrix-js-sdk/lib/sliding-sync-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followImagePackRooms } from './image-pack-rooms';
import { createSlidingSync, focusRoom } from './sliding-sync';

const ME = '@me:hs';
const PACK_STATE = [
  ['m.room.image_pack', '*'],
  ['im.ponies.room_emotes', '*'],
];

const joined = (membership = 'join'): MSC3575RoomData =>
  ({
    name: 'Room',
    initial: true,
    required_state: [
      {
        type: 'm.room.member',
        state_key: ME,
        sender: ME,
        event_id: `$${membership}`,
        origin_server_ts: 1,
        content: { membership },
      },
    ],
    timeline: [],
  }) as unknown as MSC3575RoomData;

const packRooms = (content: unknown, type = 'm.image_pack.rooms') => ({
  account_data: { global: [{ type, content }] },
});

const added = (...roomIds: string[]) => ({
  rooms: Object.fromEntries(roomIds.map((id) => [id, { '': {} }])),
});

interface Answer {
  rooms?: Record<string, MSC3575RoomData>;
  extensions?: Record<string, object>;
}

/** A syncing client whose homeserver holds each request until the test answers it. */
function setup() {
  const client: MatrixClient = createClient({
    baseUrl: 'https://hs.example',
    userId: ME,
  });
  const requests: MSC3575SlidingSyncRequest[] = [];
  let respond: (response: MSC3575SlidingSyncResponse) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  vi.spyOn(client, 'slidingSync').mockImplementation(
    (body, _proxy, signal) =>
      new Promise((resolve, reject) => {
        requests.push(structuredClone({ ...body, extensions: {} }));
        respond = resolve;
        fail = reject;
        signal?.addEventListener('abort', () => reject(signal.reason));
      }),
  );
  const { slidingSync } = createSlidingSync(client);
  followImagePackRooms(client, slidingSync);
  new SlidingSyncSdk(slidingSync, client, {}, { logger });
  void slidingSync.start();

  const nextRequest = async (after: number) => {
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(after));
    // A changed subscription aborts the request in flight; let its replacement go out.
    await new Promise((resolve) => setTimeout(resolve));
    return requests.at(-1)!;
  };
  /** Answers the open request and returns the one that follows. */
  const answer = async ({ rooms = {}, extensions = {} }: Answer) => {
    const count = requests.length;
    respond({
      pos: `p${count}`,
      lists: { all_rooms: { count: 5 } },
      rooms,
      extensions,
    });
    return nextRequest(count);
  };
  const forget = async () => {
    const count = requests.length;
    fail(Object.assign(new Error('unknown pos'), { httpStatus: 400 }));
    return nextRequest(count);
  };
  const ready = () => nextRequest(0);
  return { slidingSync, requests, answer, forget, ready, nextRequest };
}

const subscribed = (request: MSC3575SlidingSyncRequest) =>
  Object.keys(request.room_subscriptions ?? {});

describe('followImagePackRooms', () => {
  let stop: (() => void) | undefined;
  const start = async () => {
    const server = setup();
    stop = () => server.slidingSync.stop();
    await server.ready();
    return server;
  };

  beforeEach(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(() => undefined);
    }
  });
  afterEach(() => {
    stop?.();
    vi.restoreAllMocks();
  });

  it('asks for the packs, and no messages, of the rooms they were added from', async () => {
    const { answer } = await start();

    const request = await answer({
      rooms: { '!packs:hs': joined(), '!other:hs': joined() },
      extensions: packRooms(added('!packs:hs')),
    });

    expect(request.room_subscriptions).toEqual({
      '!packs:hs': { timeline_limit: 0, required_state: PACK_STATE },
    });
    expect(request.lists?.['all_rooms'].required_state).not.toContainEqual(
      PACK_STATE[0],
    );
  });

  it('reads the older account data only while the current one is missing', async () => {
    const { answer } = await start();
    const older = {
      rooms: { '!older:hs': { '': true }, '!none:hs': {}, '!bad:hs': 7 },
    };
    const rooms = {
      '!older:hs': joined(),
      '!none:hs': joined(),
      '!bad:hs': joined(),
      '!current:hs': joined(),
    };

    expect(
      subscribed(
        await answer({
          rooms,
          extensions: packRooms(older, 'im.ponies.emote_rooms'),
        }),
      ),
    ).toEqual(['!older:hs']);
    expect(
      subscribed(await answer({ extensions: packRooms(added('!current:hs')) })),
    ).toEqual(['!current:hs']);
  });

  it.each([
    undefined,
    null,
    'x',
    [],
    { rooms: null },
    { rooms: ['!packs:hs'] },
  ])('asks for nothing when the account data is %j', async (content) => {
    const { answer } = await start();

    const request = await answer({
      rooms: { '!packs:hs': joined() },
      extensions: packRooms(content),
    });

    expect(request.room_subscriptions).toBeUndefined();
  });

  it('follows packs that are added and removed while running', async () => {
    const { answer } = await start();
    const rooms = { '!a:hs': joined(), '!b:hs': joined() };
    await answer({ rooms, extensions: packRooms(added('!a:hs')) });

    expect(
      subscribed(await answer({ extensions: packRooms(added('!b:hs')) })),
    ).toEqual(['!b:hs']);
    expect(
      subscribed(await answer({ extensions: packRooms({ rooms: {} }) })),
    ).toEqual([]);
  });

  it('asks only for rooms the person is in, once they have loaded', async () => {
    const { answer } = await start();
    const first = await answer({
      rooms: { '!invited:hs': joined('invite') },
      extensions: packRooms(added('!late:hs', '!invited:hs', 'not a room')),
    });
    expect(subscribed(first)).toEqual([]);

    const loaded = await answer({ rooms: { '!late:hs': joined() } });
    expect(subscribed(loaded)).toEqual(['!late:hs']);

    const left = await answer({ rooms: { '!late:hs': joined('leave') } });
    expect(subscribed(left)).toEqual([]);
  });

  it.each(['constructor', 'toString', '__proto__', 'not a room'])(
    'keeps syncing when the account data names %s as a room',
    async (key) => {
      const { answer } = await start();
      const next = await answer({
        rooms: { '!a:hs': joined() },
        extensions: packRooms(added(key, '!a:hs')),
      });
      expect(subscribed(next)).toEqual(['!a:hs']);
    },
  );

  it('asks for a bounded number of rooms', async () => {
    const { answer } = await start();
    const ids = Array.from({ length: 150 }, (_, i) => `!r${i}:hs`);

    const request = await answer({
      rooms: Object.fromEntries(ids.map((id) => [id, joined()])),
      extensions: packRooms(added(...ids)),
    });

    expect(subscribed(request)).toHaveLength(100);
  });

  it('keeps the open room loaded in full next to the pack rooms', async () => {
    const { slidingSync, requests, answer, nextRequest } = await start();
    await answer({
      rooms: { '!packs:hs': joined(), '!open:hs': joined() },
      extensions: packRooms(added('!packs:hs')),
    });
    const show = (roomId: string | null) => {
      focusRoom(slidingSync, roomId, true);
      return nextRequest(requests.length);
    };
    const all = expect.objectContaining({ required_state: [['*', '*']] });
    const packs = expect.objectContaining({ required_state: PACK_STATE });

    expect((await show('!open:hs')).room_subscriptions).toEqual({
      '!open:hs': all,
      '!packs:hs': packs,
    });
    expect((await show('!packs:hs')).room_subscriptions).toEqual({
      '!packs:hs': all,
    });
    // Its packs change while it is open.
    expect(
      (await answer({ extensions: packRooms(added('!packs:hs', '!open:hs')) }))
        .room_subscriptions,
    ).toEqual({ '!packs:hs': all, '!open:hs': packs });
    expect((await show(null)).room_subscriptions).toEqual({
      '!packs:hs': packs,
      '!open:hs': packs,
    });
  });

  it('asks again after the server forgets the connection', async () => {
    const { answer, forget } = await start();
    await answer({
      rooms: { '!packs:hs': joined() },
      extensions: packRooms(added('!packs:hs')),
    });

    const request = await forget();

    expect(request.pos).toBeUndefined();
    expect(subscribed(request)).toEqual(['!packs:hs']);
  });

  it('leaves the open request alone while the rooms stay the same', async () => {
    const { slidingSync, answer } = await start();
    await answer({
      rooms: { '!packs:hs': joined() },
      extensions: packRooms(added('!packs:hs')),
    });
    const resend = vi.spyOn(slidingSync, 'resend');

    await answer({ extensions: packRooms(added('!packs:hs')) });

    expect(resend).not.toHaveBeenCalled();
  });
});
