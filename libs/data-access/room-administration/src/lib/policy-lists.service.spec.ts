import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClientEvent, RoomEvent, RoomStateEvent } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  POLICY_GLOB_RULES_MAX_PER_LIST,
  POLICY_RULES_MAX_PER_LIST,
} from '@trinity/util/matrix';
import {
  WATCHED_POLICY_LISTS_EVENT,
  WATCHED_POLICY_LISTS_MAX,
} from './policy-lists';
import {
  PolicyListsService,
  WATCHED_LISTS_WRITE_TIMEOUT_MS,
} from './policy-lists.service';
import { RoomAdministrationError } from './room-administration-error';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve));
const LIST = '!list:lists.example';
const LIST_REFERENCE = `https://matrix.to/#/${LIST}?via=lists.example`;

interface StateEvent {
  readonly type: string;
  readonly stateKey: string;
  readonly content: object;
}

function fakeRoom(roomId: string, name: string, membership = 'join') {
  const state = new Map<string, Map<string, object>>();
  const eventOf = (type: string, stateKey: string, content: object) => ({
    getType: () => type,
    getRoomId: () => roomId,
    getStateKey: () => stateKey,
    getContent: () => content,
  });
  const room = {
    roomId,
    name,
    membership,
    getMyMembership: () => room.membership,
    getLiveTimeline: () => ({
      getState: () => ({
        getStateEvents: (type: string) =>
          [...(state.get(type) ?? [])].map(([stateKey, content]) =>
            eventOf(type, stateKey, content),
          ),
      }),
    }),
    /** Store a state event and return it as the SDK would emit it. */
    put({ type, stateKey, content }: StateEvent) {
      (state.get(type) ?? state.set(type, new Map()).get(type))?.set(
        stateKey,
        content,
      );
      return eventOf(type, stateKey, content);
    },
  };
  return room;
}

type FakeRoom = ReturnType<typeof fakeRoom>;

function fakeClient(userId: string, data: Record<string, object> = {}) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const store = new Map(Object.entries(data));
  const rooms = new Map<string, FakeRoom>();
  const accountDataEvent = (type: string) => ({ getType: () => type });
  const client = {
    getUserId: () => userId,
    getRoom: (roomId: string) => rooms.get(roomId) ?? null,
    getAccountData: (type: string) => {
      const content = store.get(type);
      return content ? { getContent: () => content } : undefined;
    },
    setAccountData: vi.fn(async (type: string, content: object) => {
      store.set(type, content);
      client.emit(ClientEvent.AccountData, accountDataEvent(type));
      return {};
    }),
    getRoomIdForAlias: vi.fn(async (alias: string) => {
      if (alias !== '#bans:lists.example') throw new Error('M_NOT_FOUND');
      return { room_id: LIST, servers: ['lists.example', 'b', 'c', 'd'] };
    }),
    joinRoom: vi.fn(async (roomId: string) => {
      const room = rooms.get(roomId) ?? fakeRoom(roomId, 'Joined list');
      room.membership = 'join';
      rooms.set(roomId, room);
      client.emit(RoomEvent.MyMembership, room);
      return room;
    }),
    on(event: string, fn: (...args: unknown[]) => void) {
      (listeners.get(event) ?? listeners.set(event, new Set()).get(event))?.add(
        fn,
      );
      return client;
    },
    off(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn);
      return client;
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
    listenerCount: () =>
      [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    addRoom(room: FakeRoom) {
      rooms.set(room.roomId, room);
      return room;
    },
    /** A state event arriving over sync. */
    receive(room: FakeRoom, event: StateEvent) {
      client.emit(RoomStateEvent.Events, room.put(event));
    },
    syncFromElsewhere(type: string, content: object) {
      store.set(type, content);
      client.emit(ClientEvent.AccountData, accountDataEvent(type));
    },
    stored: (type: string) => store.get(type),
  };
  return client;
}

type FakeClient = ReturnType<typeof fakeClient>;

const userBan = (
  entity: string,
  reason = 'spam',
  type = 'm.policy.rule.user',
): StateEvent => ({
  type,
  stateKey: `rule:${entity}`,
  content: { entity, recommendation: 'm.ban', reason },
});

function setup(first: FakeClient | null) {
  const instance = signal(first);
  const matrix = {
    get isInitialized() {
      return instance() !== null;
    },
    get instance() {
      return instance();
    },
    activeUserId: () => instance()?.getUserId() ?? null,
  };
  TestBed.configureTestingModule({
    providers: [
      PolicyListsService,
      { provide: MatrixClientService, useValue: matrix },
    ],
  });
  const service = TestBed.inject(PolicyListsService);
  const switchTo = async (next: FakeClient) => {
    instance.set(next);
    TestBed.inject(ApplicationRef).tick();
    await flush();
  };
  return { service, switchTo };
}

/** A client that watches one joined list holding one rule against `@bad:evil.example`. */
function watchingClient(userId = '@me:home.example') {
  const client = fakeClient(userId, {
    [WATCHED_POLICY_LISTS_EVENT]: { references: [LIST_REFERENCE] },
  });
  const room = client.addRoom(fakeRoom(LIST, 'Community bans'));
  room.put(userBan('@bad:evil.example', 'abuse'));
  return { client, room };
}

describe('PolicyListsService', () => {
  it('projects the watched lists and their rules while held', async () => {
    const { client, room } = watchingClient();
    room.put({
      type: 'm.policy.rule.server',
      stateKey: 'rule:evil',
      content: { entity: '*.spam.example', recommendation: 'm.ban' },
    });
    const { service } = setup(client);
    expect(service.lists()).toEqual([]);
    expect(service.matchUser('@bad:evil.example')).toBeNull();

    const held = service.runProjection().subscribe();
    await flush();

    expect(service.lists()).toEqual([
      {
        roomId: LIST,
        name: 'Community bans',
        joined: true,
        ruleCount: 2,
        truncated: false,
      },
    ]);
    expect(service.matchUser('@bad:evil.example')).toEqual({
      listId: LIST,
      listName: 'Community bans',
      kind: 'user',
      entity: '@bad:evil.example',
      reason: 'abuse',
    });
    expect(service.matchUser('@anyone:a.spam.example')?.kind).toBe('server');
    expect(service.matchUser('@fine:home.example')).toBeNull();

    held.unsubscribe();
    expect(service.lists()).toEqual([]);
    expect(service.matchUser('@bad:evil.example')).toBeNull();
    expect(client.listenerCount()).toBe(0);
  });

  it('reads no rules from a room that is not listed as watched', async () => {
    const client = fakeClient('@me:home.example');
    client.addRoom(fakeRoom(LIST, 'Unwatched')).put(userBan('@bad:b.c'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.lists()).toEqual([]);
    expect(service.matchUser('@bad:b.c')).toBeNull();
  });

  it('shows a listed room the account is not in as not joined, with no rules', async () => {
    const { client, room } = watchingClient();
    room.membership = 'leave';
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.lists()).toEqual([
      {
        roomId: LIST,
        name: null,
        joined: false,
        ruleCount: 0,
        truncated: false,
      },
    ]);
    expect(service.matchUser('@bad:evil.example')).toBeNull();
  });

  it('follows rules as they are added, changed and removed', async () => {
    const { client, room } = watchingClient();
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    client.receive(room, userBan('@new:b.c', 'new spammer'));
    await flush();
    expect(service.matchUser('@new:b.c')?.reason).toBe('new spammer');
    expect(service.lists()[0].ruleCount).toBe(2);

    client.receive(room, userBan('@new:b.c', 'changed'));
    await flush();
    expect(service.matchUser('@new:b.c')?.reason).toBe('changed');

    client.receive(room, {
      type: 'm.policy.rule.user',
      stateKey: 'rule:@new:b.c',
      content: {},
    });
    await flush();
    expect(service.matchUser('@new:b.c')).toBeNull();
    expect(service.lists()[0].ruleCount).toBe(1);
  });

  it('reads rules under the older type names, and lets the newest name decide', async () => {
    const { client, room } = watchingClient();
    room.put(userBan('@legacy:b.c', 'old', 'm.room.rule.user'));
    room.put(userBan('@older:b.c', 'older', 'org.matrix.mjolnir.rule.user'));
    // Removed under the current name; a copy is still there under an older one.
    room.put(userBan('@lifted:b.c', 'stale', 'm.room.rule.user'));
    room.put({
      type: 'm.policy.rule.user',
      stateKey: 'rule:@lifted:b.c',
      content: {},
    });
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.matchUser('@legacy:b.c')?.reason).toBe('old');
    expect(service.matchUser('@older:b.c')?.reason).toBe('older');
    expect(service.matchUser('@lifted:b.c')).toBeNull();
  });

  it('ignores state changes in rooms it does not watch', async () => {
    const { client } = watchingClient();
    const elsewhere = client.addRoom(fakeRoom('!chat:b.c', 'Chat'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();
    const before = service.lists();

    client.receive(elsewhere, userBan('@x:b.c'));
    await flush();

    expect(service.lists()).toBe(before);
    expect(service.matchUser('@x:b.c')).toBeNull();
  });

  it('stops reading a list at the rule cap and says so', async () => {
    const { client, room } = watchingClient();
    for (let index = 0; index < POLICY_RULES_MAX_PER_LIST + 5; index += 1) {
      room.put(userBan(`@u${index}:b.c`));
    }
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.lists()[0]).toMatchObject({
      ruleCount: POLICY_RULES_MAX_PER_LIST,
      truncated: true,
    });
  });

  it('removes control characters from a list name and a reason', async () => {
    const client = fakeClient('@me:home.example', {
      [WATCHED_POLICY_LISTS_EVENT]: { references: [LIST_REFERENCE] },
    });
    client
      .addRoom(fakeRoom(LIST, 'Bans\u202E\u0000'))
      .put(userBan('@bad:b.c', 'evil\u202Etxt.exe'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.lists()[0].name).toBe('Bans');
    expect(service.matchUser('@bad:b.c')?.reason).toBe('evil txt.exe');
  });

  it('picks up a list added on another device', async () => {
    const client = fakeClient('@me:home.example');
    client.addRoom(fakeRoom(LIST, 'Community bans')).put(userBan('@bad:b.c'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();
    expect(service.lists()).toEqual([]);

    client.syncFromElsewhere(WATCHED_POLICY_LISTS_EVENT, {
      references: [LIST_REFERENCE],
    });
    await flush();

    expect(service.lists().map((list) => list.roomId)).toEqual([LIST]);
    expect(service.matchUser('@bad:b.c')).not.toBeNull();
  });

  it('looks up an alias without changing anything', async () => {
    const client = fakeClient('@me:home.example');
    const { service } = setup(client);

    expect(await firstValueFrom(service.lookUp('#bans:lists.example'))).toEqual(
      {
        roomId: LIST,
        via: ['lists.example', 'b', 'c'],
        joined: false,
        watched: false,
      },
    );
    expect(client.joinRoom).not.toHaveBeenCalled();
    expect(client.setAccountData).not.toHaveBeenCalled();
  });

  it('says when the looked-up room is already joined and watched', async () => {
    const { client } = watchingClient();
    const { service } = setup(client);

    expect(await firstValueFrom(service.lookUp(LIST))).toMatchObject({
      joined: true,
      watched: true,
    });
  });

  it('refuses an address that names no room, and one the server does not know', async () => {
    const { service } = setup(fakeClient('@me:home.example'));

    await expect(
      firstValueFrom(service.lookUp('@someone:b.c')),
    ).rejects.toMatchObject({ outcome: { failure: 'invalid-input' } });
    await expect(
      firstValueFrom(service.lookUp('#missing:b.c')),
    ).rejects.toBeInstanceOf(RoomAdministrationError);
  });

  it('watches a joined room without joining again', async () => {
    const client = fakeClient('@me:home.example');
    client.addRoom(fakeRoom(LIST, 'Community bans')).put(userBan('@bad:b.c'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    await firstValueFrom(service.watch({ roomId: LIST, via: [] }), {
      defaultValue: undefined,
    });
    await flush();

    expect(client.joinRoom).not.toHaveBeenCalled();
    expect(client.stored(WATCHED_POLICY_LISTS_EVENT)).toEqual({
      references: [LIST_REFERENCE],
    });
    expect(service.matchUser('@bad:b.c')).not.toBeNull();
  });

  it('joins a room the account is not in before watching it', async () => {
    const client = fakeClient('@me:home.example');
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    await firstValueFrom(service.watch({ roomId: LIST, via: ['v.example'] }), {
      defaultValue: undefined,
    });
    await flush();

    expect(client.joinRoom).toHaveBeenCalledWith(LIST, {
      viaServers: ['v.example'],
    });
    expect(service.lists()).toMatchObject([{ roomId: LIST, joined: true }]);
  });

  it('does not list a room whose join failed', async () => {
    const client = fakeClient('@me:home.example');
    client.joinRoom.mockRejectedValueOnce(new Error('M_FORBIDDEN'));
    const { service } = setup(client);

    await expect(
      firstValueFrom(service.watch({ roomId: LIST, via: [] })),
    ).rejects.toMatchObject({ outcome: { operation: 'watch-policy-list' } });
    expect(client.setAccountData).not.toHaveBeenCalled();
  });

  it('unwatches without leaving, keeping what it does not understand', async () => {
    const other = 'https://matrix.to/#/#other-bot-list:b.c';
    const client = fakeClient('@me:home.example', {
      [WATCHED_POLICY_LISTS_EVENT]: {
        'org.example.extra': 1,
        references: [other, LIST_REFERENCE],
      },
    });
    client.addRoom(fakeRoom(LIST, 'Community bans')).put(userBan('@bad:b.c'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    await firstValueFrom(service.unwatch(LIST), { defaultValue: undefined });
    await flush();

    expect(client.stored(WATCHED_POLICY_LISTS_EVENT)).toEqual({
      'org.example.extra': 1,
      references: [other],
    });
    expect(client.getRoom(LIST)?.getMyMembership()).toBe('join');
    expect(service.lists()).toEqual([]);
    expect(service.matchUser('@bad:b.c')).toBeNull();
  });

  it('applies two quick writes to the newest content, in order', async () => {
    const client = fakeClient('@me:home.example');
    client.addRoom(fakeRoom(LIST, 'One'));
    client.addRoom(fakeRoom('!two:b.c', 'Two'));
    const { service } = setup(client);

    await Promise.all([
      firstValueFrom(service.watch({ roomId: LIST, via: [] }), {
        defaultValue: undefined,
      }),
      firstValueFrom(service.watch({ roomId: '!two:b.c', via: [] }), {
        defaultValue: undefined,
      }),
    ]);

    expect(client.stored(WATCHED_POLICY_LISTS_EVENT)).toEqual({
      references: [LIST_REFERENCE, 'https://matrix.to/#/!two:b.c?via=b.c'],
    });
  });

  it('leaves out patterns past the pattern cap, keeps literal rules, and says so', async () => {
    const { client, room } = watchingClient();
    for (
      let index = 0;
      index < POLICY_GLOB_RULES_MAX_PER_LIST + 3;
      index += 1
    ) {
      room.put(userBan(`@spam${index}*:b.c`));
    }
    room.put(userBan('@after:b.c'));
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.lists()[0]).toMatchObject({
      // The patterns up to the cap, the fixture's rule and the literal one after them.
      ruleCount: POLICY_GLOB_RULES_MAX_PER_LIST + 2,
      truncated: true,
    });
    expect(service.matchUser('@after:b.c')).not.toBeNull();
  });

  it('follows a watched list being renamed', async () => {
    const { client, room } = watchingClient();
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    room.name = 'Renamed bans';
    client.emit(RoomEvent.Name, room);
    await flush();

    expect(service.lists()[0].name).toBe('Renamed bans');
    expect(service.matchUser('@bad:evil.example')?.listName).toBe(
      'Renamed bans',
    );
  });

  it('never marks the account itself, whatever a list says', async () => {
    const { client, room } = watchingClient();
    room.put({
      type: 'm.policy.rule.server',
      stateKey: 'rule:home',
      content: { entity: 'home.example', recommendation: 'm.ban' },
    });
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.matchUser('@me:home.example')).toBeNull();
    expect(service.matchUser('@other:home.example')).not.toBeNull();
  });

  it('counts the references that name a list by alias, which it does not watch', async () => {
    const client = fakeClient('@me:home.example', {
      [WATCHED_POLICY_LISTS_EVENT]: {
        references: [
          'https://matrix.to/#/#bans:lists.example',
          LIST_REFERENCE,
          'nonsense',
        ],
      },
    });
    const { service } = setup(client);
    service.runProjection().subscribe();
    await flush();

    expect(service.aliasReferences()).toBe(1);
    expect(service.lists().map((list) => list.roomId)).toEqual([LIST]);
  });

  describe('at the cap of watched lists', () => {
    const fullClient = () =>
      fakeClient('@me:home.example', {
        [WATCHED_POLICY_LISTS_EVENT]: {
          references: Array.from(
            { length: WATCHED_POLICY_LISTS_MAX },
            (_, index) => `https://matrix.to/#/!full${index}:b.c`,
          ),
        },
      });

    it('refuses to look up one more list, before anyone is asked to join', async () => {
      const { service } = setup(fullClient());

      await expect(
        firstValueFrom(service.lookUp('#bans:lists.example')),
      ).rejects.toMatchObject({ reason: 'too-many-lists' });
    });

    it('refuses to watch one more list without joining its room', async () => {
      const client = fullClient();
      const { service } = setup(client);

      await expect(
        firstValueFrom(service.watch({ roomId: LIST, via: [] })),
      ).rejects.toMatchObject({ reason: 'too-many-lists' });
      expect(client.joinRoom).not.toHaveBeenCalled();
      expect(client.setAccountData).not.toHaveBeenCalled();
    });

    it('still looks up a list that is already one of them', async () => {
      const { service } = setup(fullClient());

      expect(await firstValueFrom(service.lookUp('!full3:b.c'))).toMatchObject({
        watched: true,
      });
    });
  });

  it('says the room was joined when the list then cannot be saved', async () => {
    const client = fakeClient('@me:home.example');
    client.setAccountData.mockRejectedValueOnce(new Error('M_UNKNOWN'));
    const { service } = setup(client);

    await expect(
      firstValueFrom(service.watch({ roomId: LIST, via: [] })),
    ).rejects.toMatchObject({
      reason: 'joined-not-saved',
      outcome: { failure: 'partial-update' },
    });
    expect(client.joinRoom).toHaveBeenCalled();
  });

  it('does not claim a join when the room was already joined and saving fails', async () => {
    const client = fakeClient('@me:home.example');
    client.addRoom(fakeRoom(LIST, 'Community bans'));
    client.setAccountData.mockRejectedValueOnce(new Error('M_UNKNOWN'));
    const { service } = setup(client);

    const failure = await firstValueFrom(
      service.watch({ roomId: LIST, via: [] }),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RoomAdministrationError);
    expect(failure).not.toHaveProperty('reason');
  });

  it('refuses, before joining, to write over stored lists it cannot read', async () => {
    const stored = { references: { [LIST]: true } };
    const client = fakeClient('@me:home.example', {
      [WATCHED_POLICY_LISTS_EVENT]: stored,
    });
    const { service } = setup(client);

    await expect(
      firstValueFrom(service.watch({ roomId: LIST, via: [] })),
    ).rejects.toMatchObject({ reason: 'unreadable-account-data' });
    expect(client.joinRoom).not.toHaveBeenCalled();
    expect(client.stored(WATCHED_POLICY_LISTS_EVENT)).toBe(stored);
  });

  describe('while sync is stalled', () => {
    afterEach(() => vi.useRealTimers());

    it('fails a write that never comes back, and lets the next one run', async () => {
      const client = fakeClient('@me:home.example');
      client.addRoom(fakeRoom(LIST, 'Community bans'));
      const { service } = setup(client);
      vi.useFakeTimers();
      client.setAccountData.mockReturnValueOnce(new Promise(() => undefined));

      const stalled = firstValueFrom(
        service.watch({ roomId: LIST, via: [] }),
      ).catch((error: unknown) => error);
      const next = firstValueFrom(service.watch({ roomId: LIST, via: [] }), {
        defaultValue: undefined,
      });
      await vi.advanceTimersByTimeAsync(WATCHED_LISTS_WRITE_TIMEOUT_MS);

      expect(await stalled).toBeInstanceOf(RoomAdministrationError);
      await next;
      expect(client.stored(WATCHED_POLICY_LISTS_EVENT)).toEqual({
        references: [LIST_REFERENCE],
      });
    });
  });

  it('fails a write while no account is signed in', async () => {
    const { service } = setup(null);

    await expect(
      firstValueFrom(service.watch({ roomId: LIST, via: [] })),
    ).rejects.toMatchObject({ outcome: { failure: 'not-signed-in' } });
  });

  it("shows each account its own lists and never marks another account's rooms", async () => {
    const { client: first } = watchingClient('@one:home.example');
    const second = fakeClient('@two:home.example');
    const { service, switchTo } = setup(first);
    service.runProjection().subscribe();
    await flush();
    expect(
      service.matchUser('@bad:evil.example', '@one:home.example'),
    ).not.toBeNull();
    expect(
      service.matchUser('@bad:evil.example', '@two:home.example'),
    ).toBeNull();

    await switchTo(second);

    expect(service.lists()).toEqual([]);
    expect(service.matchUser('@bad:evil.example')).toBeNull();
    expect(first.listenerCount()).toBe(0);

    await firstValueFrom(service.watch({ roomId: '!theirs:b.c', via: [] }), {
      defaultValue: undefined,
    });
    expect(first.setAccountData).not.toHaveBeenCalled();
    expect(second.setAccountData).toHaveBeenCalled();
  });
});
