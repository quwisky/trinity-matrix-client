import { TestBed } from '@angular/core/testing';
import { ConnectionError, HTTPError, MatrixError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import {
  NEVER,
  Observable,
  Subject,
  TimeoutError,
  firstValueFrom,
  map,
  of,
  throwError,
  timer,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READ_TIMEOUT_MS } from './admin-request';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import {
  ServerAdminRoomsService,
  type RoomDeletion,
} from './server-admin-rooms.service';

const ME = '@me:hs';
const ROOM = '!a/b?:hs';
const ROOM_PATH = '!a%2Fb%3F%3Ahs';

const RAW_ROOM = {
  room_id: ROOM,
  name: 'Lounge',
  canonical_alias: '#lounge:hs',
  joined_members: 12,
  encryption: 'm.megolm.v1.aes-sha2',
};

function setup(answer: unknown = {}) {
  const get = vi.fn((..._request: unknown[]) => of(answer));
  const send = vi.fn((..._request: unknown[]) => of(answer));
  TestBed.configureTestingModule({
    providers: [MockProvider(ServerAdminRequests, { get, send } as never)],
  });
  return { rooms: TestBed.inject(ServerAdminRoomsService), get, send };
}

const failing = (error: unknown) => throwError(() => error);

describe('ServerAdminRoomsService', () => {
  it('lists rooms, with the next offset as text', async () => {
    const { rooms, get } = setup({ rooms: [RAW_ROOM], next_batch: 50 });

    expect(
      await firstValueFrom(rooms.rooms(ME, { search: 'a&b', from: null })),
    ).toEqual({
      items: [
        {
          roomId: ROOM,
          name: 'Lounge',
          alias: '#lounge:hs',
          members: 12,
          encrypted: true,
        },
      ],
      next: '50',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/rooms', {
      limit: 50,
      search_term: 'a&b',
    });
  });

  it('leaves an empty search out and asks from an offset', async () => {
    const { rooms, get } = setup({ rooms: [] });

    expect(
      await firstValueFrom(rooms.rooms(ME, { search: '', from: '50' })),
    ).toEqual({ items: [], next: null });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/rooms', {
      limit: 50,
      from: '50',
    });
  });

  it.each(['#lounge', '#Lounge:hs', '#lounge:h'])(
    'finds a room by its address, typed as %s',
    async (search) => {
      const { rooms, get } = setup({
        rooms: [
          RAW_ROOM,
          { ...RAW_ROOM, room_id: '!b:hs', canonical_alias: '#sunlounge:hs' },
          { ...RAW_ROOM, room_id: '!c:hs', canonical_alias: null },
        ],
      });

      const { items } = await firstValueFrom(
        rooms.rooms(ME, { search, from: null }),
      );

      expect(items.map(({ roomId }) => roomId)).toEqual([ROOM]);
      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/rooms', {
        limit: 50,
        search_term: search.slice(1).split(':')[0],
      });
    },
  );

  it("doesn't answer another server's address with a room of the same name", async () => {
    const { rooms } = setup({ rooms: [RAW_ROOM] });

    expect(
      await firstValueFrom(
        rooms.rooms(ME, { search: '#lounge:elsewhere', from: null }),
      ),
    ).toEqual({ items: [], next: null });
  });

  it('finds a name that begins as an address does', async () => {
    const { rooms } = setup({
      rooms: [{ ...RAW_ROOM, name: '#General: chat' }],
    });

    const { items } = await firstValueFrom(
      rooms.rooms(ME, { search: '#general: chat', from: null }),
    );

    expect(items).toHaveLength(1);
  });

  it('goes on to the next page while none of the rooms has the address', async () => {
    const { rooms, get } = setup();
    get
      .mockReturnValueOnce(
        of({
          rooms: [{ ...RAW_ROOM, canonical_alias: null }],
          next_batch: 50,
        }),
      )
      .mockReturnValueOnce(of({ rooms: [RAW_ROOM], next_batch: 100 }));

    const page = await firstValueFrom(
      rooms.rooms(ME, { search: '#lounge:hs', from: null }),
    );

    expect(page.items.map(({ roomId }) => roomId)).toEqual([ROOM]);
    expect(page.next).toBe('100');
    expect(get).toHaveBeenLastCalledWith(ME, '/v1/rooms', {
      limit: 50,
      search_term: 'lounge',
      from: '50',
    });
  });

  describe('an address that none of the rooms on a page has', () => {
    const OTHERS = { rooms: [{ ...RAW_ROOM, canonical_alias: null }] };

    it('is looked for on five pages at most, and then from there', async () => {
      const { rooms, get } = setup();
      get.mockImplementation((_account, _path, query) => {
        const { from = '0' } = query as { from?: string };
        return of({ ...OTHERS, next_batch: Number(from) + 50 });
      });

      expect(
        await firstValueFrom(
          rooms.rooms(ME, { search: '#lounge:hs', from: '100' }),
        ),
      ).toEqual({ items: [], next: '350' });
      expect(get).toHaveBeenCalledTimes(5);
    });

    it('is not looked for on the same page again', async () => {
      const { rooms, get } = setup({ ...OTHERS, next_batch: 50 });

      expect(
        await firstValueFrom(
          rooms.rooms(ME, { search: '#lounge:hs', from: null }),
        ),
      ).toEqual({ items: [], next: null });
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('is not looked for any further once nobody waits for it', () => {
      const { rooms, get } = setup();
      const pages = [new Subject<unknown>(), new Subject<unknown>()];
      get.mockReturnValueOnce(pages[0]).mockReturnValueOnce(pages[1]);
      const search = rooms
        .rooms(ME, { search: '#lounge:hs', from: null })
        .subscribe();
      pages[0].next({ ...OTHERS, next_batch: 50 });
      expect(pages[1].observed).toBe(true);

      search.unsubscribe();

      expect(pages[1].observed).toBe(false);
      expect(get).toHaveBeenCalledTimes(2);
    });
  });

  it.each([0, 50, '50'])(
    'has no further page when the server names %j after the offset 50',
    async (next_batch) => {
      const { rooms } = setup({ rooms: [RAW_ROOM], next_batch });

      const { items, next } = await firstValueFrom(
        rooms.rooms(ME, { search: '', from: '50' }),
      );

      expect(items).toHaveLength(1);
      expect(next).toBeNull();
    },
  );

  it.each(['#', '#:', '#:hs'])(
    'sends %s as it is, for want of an address in it',
    async (search) => {
      const { rooms, get } = setup({ rooms: [RAW_ROOM] });

      const { items } = await firstValueFrom(
        rooms.rooms(ME, { search, from: null }),
      );

      expect(items).toHaveLength(1);
      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/rooms', {
        limit: 50,
        search_term: search,
      });
    },
  );

  it('asks for the room itself when the list is not searched by ID', async () => {
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      of(path === '/v1/rooms' ? { rooms: [] } : RAW_ROOM),
    );

    const { items } = await firstValueFrom(
      rooms.rooms(ME, { search: ROOM, from: null }),
    );

    expect(items.map(({ roomId }) => roomId)).toEqual([ROOM]);
    expect(get).toHaveBeenLastCalledWith(ME, `/v1/rooms/${ROOM_PATH}`);
  });

  it('finds nothing by an ID the server does not know', async () => {
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      path === '/v1/rooms'
        ? of({ rooms: [] })
        : failing(new ServerAdminError('not-found')),
    );

    expect(
      await firstValueFrom(rooms.rooms(ME, { search: '!a:hs', from: null })),
    ).toEqual({ items: [], next: null });
  });

  it('fails when the room with the ID cannot be asked for', async () => {
    const error = new ConnectionError('fetch failed');
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      path === '/v1/rooms' ? of({ rooms: [] }) : failing(error),
    );

    await expect(
      firstValueFrom(rooms.rooms(ME, { search: ROOM, from: null })),
    ).rejects.toBe(error);
  });

  it('takes a name nobody can see as none', async () => {
    const { rooms } = setup({
      rooms: [{ ...RAW_ROOM, name: ' \u200b\u3164' }],
    });

    const { items } = await firstValueFrom(
      rooms.rooms(ME, { search: '', from: null }),
    );

    expect(items[0].name).toBeNull();
  });

  it('joins a room with its block', async () => {
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      of(
        String(path).endsWith('/block')
          ? { block: true }
          : {
              ...RAW_ROOM,
              avatar: 'mxc://hs/a',
              creator: '@sam:hs',
              version: '11',
              join_rules: 'public',
              joined_local_members: 3,
            },
      ),
    );

    expect(await firstValueFrom(rooms.room(ME, ROOM))).toEqual({
      roomId: ROOM,
      name: 'Lounge',
      alias: '#lounge:hs',
      members: 12,
      encrypted: true,
      avatarMxc: 'mxc://hs/a',
      creator: '@sam:hs',
      version: '11',
      joinRule: 'public',
      localMembers: 3,
      blocked: true,
    });
    expect(get.mock.calls).toEqual([
      [ME, `/v1/rooms/${ROOM_PATH}`],
      [ME, `/v1/rooms/${ROOM_PATH}/block`],
    ]);
  });

  it.each([
    ['has no block status', failing(new ServerAdminError('unsupported'))],
    ['answers something else', of({})],
  ])('opens a room on a server that %s', async (_case, block) => {
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      String(path).endsWith('/block')
        ? (block as never)
        : of({
            room_id: ROOM,
            name: '',
            avatar: 7,
            joined_members: 'many',
          }),
    );

    expect(await firstValueFrom(rooms.room(ME, ROOM))).toEqual({
      roomId: ROOM,
      name: null,
      alias: null,
      members: 0,
      encrypted: false,
      avatarMxc: null,
      creator: null,
      version: null,
      joinRule: null,
      localMembers: 0,
      blocked: null,
    });
  });

  it.each([
    ['the connection dropped', new ConnectionError('fetch failed')],
    ['it may not be asked', new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)],
    ['the server failed', new HTTPError('bad gateway', 502)],
  ])('fails a room without its block status when %s', async (_case, error) => {
    const { rooms, get } = setup();
    get.mockImplementation((_account, path) =>
      String(path).endsWith('/block') ? failing(error) : of(RAW_ROOM),
    );

    await expect(firstValueFrom(rooms.room(ME, ROOM))).rejects.toBe(error);
  });

  it('sums up one room with one request', async () => {
    const { rooms, get } = setup(RAW_ROOM);

    expect(await firstValueFrom(rooms.summary(ME, ROOM))).toEqual({
      roomId: ROOM,
      name: 'Lounge',
      alias: '#lounge:hs',
      members: 12,
      encrypted: true,
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, `/v1/rooms/${ROOM_PATH}`);
  });

  it('does not sum up a room that is gone', async () => {
    const { rooms, get } = setup();
    get.mockReturnValue(failing(new ServerAdminError('not-found')));

    await expect(firstValueFrom(rooms.summary(ME, ROOM))).rejects.toEqual(
      new ServerAdminError('not-found'),
    );
  });

  it('lists the members', async () => {
    const { rooms, get } = setup({ members: ['@a:hs'], total: 1 });

    expect(await firstValueFrom(rooms.members(ME, ROOM))).toEqual(['@a:hs']);
    expect(get).toHaveBeenCalledExactlyOnceWith(
      ME,
      `/v1/rooms/${ROOM_PATH}/members`,
    );
  });

  it.each([{}, { members: null }, { members: '@a:hs' }])(
    'does not take %o as a list of members',
    async (answer) => {
      const { rooms } = setup(answer);

      await expect(firstValueFrom(rooms.members(ME, ROOM))).rejects.toEqual(
        new ServerAdminError('unsupported'),
      );
    },
  );

  it('blocks a room', async () => {
    const { rooms, send } = setup({ block: true });

    expect(
      await firstValueFrom(rooms.setBlocked(ME, ROOM, true)),
    ).toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      `/v1/rooms/${ROOM_PATH}/block`,
      { block: true },
    );
  });

  it('starts a deletion once', async () => {
    const { rooms, send } = setup({ delete_id: 'd1' });

    expect(
      await firstValueFrom(rooms.startDeletion(ME, ROOM, { block: true })),
    ).toBe('d1');
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'DELETE',
      `/v2/rooms/${ROOM_PATH}`,
      { block: true, purge: true },
    );
  });

  it('does not take an answer without a delete ID as a start, nor as a refusal', async () => {
    const { rooms } = setup({});

    const answer = firstValueFrom(
      rooms.startDeletion(ME, ROOM, { block: false }),
    );

    await expect(answer).rejects.toThrow('no ID');
    await expect(answer).rejects.not.toBeInstanceOf(ServerAdminError);
  });

  it('gives up on a deletion the server never answers, without taking it for a refusal', () => {
    vi.useFakeTimers();
    const { rooms, send } = setup();
    send.mockReturnValue(NEVER);
    const failed = vi.fn();
    rooms.startDeletion(ME, ROOM, { block: true }).subscribe({ error: failed });

    vi.advanceTimersByTime(READ_TIMEOUT_MS - 1);
    expect(failed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(TimeoutError));
    vi.useRealTimers();
  });

  it.each([
    [
      'the one still running',
      {
        results: [
          { delete_id: 'old', status: 'failed' },
          { delete_id: 'now', status: 'purging' },
        ],
      },
      'now',
    ],
    [
      'none once all have ended',
      { results: [{ delete_id: 'old', status: 'complete' }] },
      null,
    ],
  ])('finds %s among a room’s deletions', async (_case, answer, expected) => {
    const { rooms, get } = setup(answer);

    expect(await firstValueFrom(rooms.runningDeletion(ME, ROOM))).toBe(
      expected,
    );
    expect(get).toHaveBeenCalledExactlyOnceWith(
      ME,
      `/v2/rooms/${ROOM_PATH}/delete_status`,
    );
  });

  it('finds no deletion for a room the server has none for', async () => {
    const { rooms, get } = setup();
    get.mockReturnValue(failing(new ServerAdminError('not-found')));

    expect(await firstValueFrom(rooms.runningDeletion(ME, ROOM))).toBeNull();
  });

  it('does not take a failure for a room without a deletion', async () => {
    const { rooms, get } = setup();
    const error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    get.mockReturnValue(failing(error));

    await expect(firstValueFrom(rooms.runningDeletion(ME, ROOM))).rejects.toBe(
      error,
    );
  });

  describe('following a deletion', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    function follow(...answers: Observable<unknown>[]) {
      const { rooms, get } = setup({ status: 'active' });
      for (const answer of answers) get.mockReturnValueOnce(answer as never);
      const seen: RoomDeletion[] = [];
      const done = { complete: false, error: null as unknown };
      const subscription = rooms.followDeletion(ME, 'd/1').subscribe({
        next: (state) => seen.push(state),
        error: (error: unknown) => (done.error = error),
        complete: () => (done.complete = true),
      });
      return { get, seen, done, subscription };
    }

    it('reports running, then what could not be removed', () => {
      const { get, seen, done } = follow(
        of({ status: 'shutting_down' }),
        of({
          status: 'complete',
          shutdown_room: { failed_to_kick_users: ['@a:hs'] },
        }),
      );

      expect(seen).toEqual([{ kind: 'running' }]);
      expect(get).not.toHaveBeenCalled();
      vi.advanceTimersByTime(4000);

      expect(seen).toEqual([
        { kind: 'running' },
        { kind: 'done', notRemoved: 1 },
      ]);
      expect(done.complete).toBe(true);
      expect(get).toHaveBeenCalledWith(ME, '/v2/rooms/delete_status/d%2F1');
      vi.advanceTimersByTime(4000);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['a failed deletion', of({ status: 'failed' }), 'failed'],
      ['a cancelled one', of({ status: 'cancelled' }), 'failed'],
      [
        'one the server no longer knows',
        failing(new ServerAdminError('not-found')),
        'unknown',
      ],
    ])('ends on %s', (_case, answer, kind) => {
      const { seen, done } = follow(answer);

      vi.advanceTimersByTime(2000);

      expect(seen).toEqual([{ kind: 'running' }, { kind }]);
      expect(done.complete).toBe(true);
    });

    it('waits for one the server has not begun yet', () => {
      const { get, seen, done } = follow(of({ status: 'scheduled' }));

      vi.advanceTimersByTime(4000);

      expect(get).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([{ kind: 'running' }]);
      expect(done).toEqual({ complete: false, error: null });
    });

    it.each([
      ['a dropped connection', new ConnectionError('fetch failed')],
      ['a server error', new HTTPError('bad gateway', 502)],
      ['a request that timed out', new HTTPError('timeout', 408)],
      ['a rate limit', new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429)],
    ])('keeps asking after %s', (_case, error) => {
      const { get, seen, done } = follow(failing(error));

      vi.advanceTimersByTime(4000);

      expect(get).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([{ kind: 'running' }]);
      expect(done).toEqual({ complete: false, error: null });
    });

    it.each([
      ['the account is signed out', new ServerAdminError('not-signed-in')],
      ['it may no longer ask', new MatrixError({}, 403)],
    ])('fails when %s', (_case, error) => {
      const { done } = follow(failing(error));

      vi.advanceTimersByTime(2000);

      expect(done.error).toBe(error);
    });

    it('never asks again before the last answer is in', () => {
      const slow = timer(5000).pipe(map(() => ({ status: 'active' })));
      const { get } = follow(slow);

      vi.advanceTimersByTime(6000);
      expect(get).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(2000);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('stops asking when no longer followed', () => {
      const { get, subscription } = follow();

      vi.advanceTimersByTime(2000);
      subscription.unsubscribe();
      vi.advanceTimersByTime(10_000);

      expect(get).toHaveBeenCalledOnce();
    });
  });
});
