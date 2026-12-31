import { effect, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ConnectionError, MatrixError, createClient } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MasAccounts } from './mas-accounts';
import { NoMasInterfaceError } from './mas-admin-requests.service';
import { MasUsers, type MasUser } from './mas-users';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ChangeNotSentError, ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { ServerAdminUsersService } from './server-admin-users.service';

const ME = '@me:hs';
const DEALS = '@deals/x?:hs';
const DEALS_PATH = '%40deals%2Fx%3F%3Ahs';

const RAW_USER = {
  name: DEALS,
  displayname: 'Crypto Deals',
  avatar_url: 'mxc://hs/deals',
  admin: false,
  deactivated: false,
  locked: true,
  suspended: true,
  creation_ts: 1_700_000_000,
  appservice_id: 'irc',
};

function setup(
  answer: unknown = {},
  session: object | null = null,
  masAccounts: Partial<MasAccounts> = {},
) {
  const get = vi.fn((..._request: unknown[]) => of(answer));
  const send = vi.fn((..._request: unknown[]) => of({}));
  const find = vi.fn((..._request: unknown[]) => of<MasUser | null>(null));
  const admins = vi.fn((..._request: unknown[]) =>
    of<ReadonlySet<string>>(new Set()),
  );
  TestBed.configureTestingModule({
    providers: [
      MockProvider(ServerAdminRequests, { get, send } as never),
      MockProvider(ServerAdminSessionsService, {
        sessionOf: () => session as never,
      }),
      MockProvider(MasUsers, { find, admins }),
      MockProvider(MasAccounts, masAccounts),
    ],
  });
  return {
    users: TestBed.inject(ServerAdminUsersService),
    get,
    send,
    find,
    admins,
  };
}

describe('ServerAdminUsersService', () => {
  it('reads one user, with the creation time in milliseconds', async () => {
    const { users, get } = setup(RAW_USER);

    expect(await firstValueFrom(users.user(ME, DEALS))).toEqual({
      userId: DEALS,
      displayName: 'Crypto Deals',
      avatarMxc: 'mxc://hs/deals',
      admin: false,
      locked: true,
      deactivated: false,
      suspended: true,
      createdAt: 1_700_000_000_000,
      bridgeId: 'irc',
      manageable: 'yes',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, `/v2/users/${DEALS_PATH}`);
  });

  it('tells what the server left out apart from "no"', async () => {
    const { users } = setup({ name: DEALS, displayname: '', admin: 0 });

    expect(await firstValueFrom(users.user(ME, DEALS))).toEqual({
      userId: DEALS,
      displayName: null,
      avatarMxc: null,
      admin: false,
      locked: false,
      deactivated: false,
      suspended: null,
      createdAt: null,
      bridgeId: null,
      manageable: 'yes',
    });
  });

  it('has no creation time for a user whose server sends zero', async () => {
    const { users } = setup({ ...RAW_USER, creation_ts: 0 });

    expect((await firstValueFrom(users.user(ME, DEALS))).createdAt).toBeNull();
  });

  it('lists the rooms a user is in', async () => {
    const { users, get } = setup({
      joined_rooms: ['!a:hs', '!b:hs'],
      total: 2,
    });

    expect(await firstValueFrom(users.joinedRooms(ME, DEALS))).toEqual([
      '!a:hs',
      '!b:hs',
    ]);
    expect(get).toHaveBeenCalledExactlyOnceWith(
      ME,
      `/v1/users/${DEALS_PATH}/joined_rooms`,
    );
  });

  it('does not take an answer without rooms for none', async () => {
    const { users } = setup({});

    await expect(firstValueFrom(users.joinedRooms(ME, DEALS))).rejects.toEqual(
      new ServerAdminError('unsupported'),
    );
  });

  it('suspends a user', async () => {
    const { users, send } = setup();

    expect(
      await firstValueFrom(users.setSuspended(ME, DEALS, true)),
    ).toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      `/v1/suspend/${DEALS_PATH}`,
      { suspend: true },
    );
  });

  it('takes a name nobody can see as none', async () => {
    const { users } = setup({
      users: [{ ...RAW_USER, displayname: ' \u200b\u3164' }],
    });

    const { items } = await firstValueFrom(
      users.users(ME, { search: '', deactivated: false, from: null }),
    );

    expect(items[0].displayName).toBeNull();
  });

  it('lists users, leaving the deactivated ones out and the locked ones in', async () => {
    const { users, get } = setup({
      users: [{ ...RAW_USER, creation_ts: 1_700_000_000_000 }],
      next_token: '50',
      total: 120,
    });

    expect(
      await firstValueFrom(
        users.users(ME, { search: 'an', deactivated: false, from: null }),
      ),
    ).toEqual({
      items: [
        {
          userId: DEALS,
          displayName: 'Crypto Deals',
          avatarMxc: 'mxc://hs/deals',
          admin: false,
          locked: true,
          deactivated: false,
        },
      ],
      next: '50',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v3/users', {
      limit: 50,
      locked: true,
      name: 'an',
      deactivated: false,
    });
  });

  it.each([
    ['@deals:one.example:8448', { name: 'deals' }],
    ['@deals:ONE.example:8448', { name: 'deals' }],
    ['@deals:one.exa', { name: 'deals' }],
    ['@deals:', { name: 'deals' }],
    ['@dea', { name: 'dea' }],
    ['@', {}],
    // Someone else's server: the local user of the same name must not answer.
    ['@deals:other.org', { name: '@deals:other.org' }],
    ['@deals:one.example:9000', { name: '@deals:one.example:9000' }],
    ['Deals: official', { name: 'Deals: official' }],
  ])('searches for "%s" as %o', async (search, expected) => {
    const { users, get } = setup({ users: [] });
    const admin = '@me:One.example:8448';

    await firstValueFrom(
      users.users(admin, { search, deactivated: true, from: null }),
    );
    expect(get).toHaveBeenCalledExactlyOnceWith(admin, '/v3/users', {
      limit: 50,
      locked: true,
      ...expected,
    });
  });

  it('asks for the next page, deactivated users included', async () => {
    const { users, get } = setup({ users: [] });

    expect(
      await firstValueFrom(
        users.users(ME, { search: '', deactivated: true, from: '50' }),
      ),
    ).toEqual({ items: [], next: null });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v3/users', {
      limit: 50,
      locked: true,
      from: '50',
    });
  });

  it('leaves guests out with a separate admin access, whose server refuses to list them', async () => {
    const { users, get } = setup({ users: [] }, {});

    await firstValueFrom(
      users.users(ME, { search: '', deactivated: true, from: null }),
    );

    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v3/users', {
      limit: 50,
      locked: true,
      guests: false,
    });
  });

  it('decides on the guests when the list is asked for, and only then', () => {
    const session = signal<object | null>(null);
    const get = vi.fn((..._request: unknown[]) => of({ users: [] }));
    TestBed.configureTestingModule({
      providers: [
        MockProvider(ServerAdminRequests, { get } as never),
        MockProvider(ServerAdminSessionsService, {
          sessionOf: () => session() as never,
        }),
        MockProvider(MasUsers, { admins: () => of(new Set<string>()) }),
      ],
    });
    const list = TestBed.inject(ServerAdminUsersService).users(ME, {
      search: '',
      deactivated: true,
      from: null,
    });
    session.set({});
    TestBed.runInInjectionContext(() => effect(() => void list.subscribe()));
    TestBed.tick();
    expect(get.mock.lastCall?.[2]).toHaveProperty('guests', false);

    session.set(null);
    TestBed.tick();

    expect(get).toHaveBeenCalledOnce();
  });

  describe('with a separate admin access', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    const RAW_LIST = {
      users: [
        { ...RAW_USER, name: '@ann:hs' },
        { ...RAW_USER, name: '@bob:hs' },
      ],
      next_token: '50',
    };
    const FIRST = { search: '', deactivated: false, from: null };
    const NEXT = { ...FIRST, from: '50' };
    const marksOf = async (
      list: ReturnType<ServerAdminUsersService['users']>,
    ) => (await firstValueFrom(list)).items.map(({ admin }) => admin);
    const silenceWarnings = () =>
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    it('marks the admins the sign-in service names, on later pages too', async () => {
      const { users, admins } = setup(RAW_LIST, {});
      admins.mockReturnValue(of(new Set(['bob'])));

      expect(await marksOf(users.users(ME, FIRST))).toEqual([false, true]);
      expect(await marksOf(users.users(ME, NEXT))).toEqual([false, true]);
      expect(admins).toHaveBeenCalledExactlyOnceWith(ME);
    });

    it('reads the admins again with a new first page', async () => {
      const { users, admins } = setup(RAW_LIST, {});
      await firstValueFrom(users.users(ME, FIRST));
      admins.mockReturnValue(of(new Set(['ann'])));

      expect(await marksOf(users.users(ME, FIRST))).toEqual([true, false]);
    });

    it('does not use the marks of an earlier access', async () => {
      const session = signal<object>({});
      const { users, admins } = setup(RAW_LIST);
      const sessions = TestBed.inject(ServerAdminSessionsService);
      sessions.sessionOf = () => session() as never;
      await firstValueFrom(users.users(ME, FIRST));

      session.set({});
      admins.mockReturnValue(of(new Set(['bob'])));

      expect(await marksOf(users.users(ME, NEXT))).toEqual([false, true]);
    });

    it('lists users without marks when the admins could not be read, and logs it once', async () => {
      const warn = silenceWarnings();
      const { users, admins } = setup(RAW_LIST, {});
      admins.mockReturnValue(throwError(() => new Error('about @ann:hs')));

      expect(await marksOf(users.users(ME, FIRST))).toEqual([false, false]);
      expect(await marksOf(users.users(ME, NEXT))).toEqual([false, false]);

      expect(admins).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ann|me:hs/);
    });

    it('waits 5 s for the marks, and no longer', async () => {
      vi.useFakeTimers();
      const warn = silenceWarnings();
      const { users, admins } = setup(RAW_LIST, {});
      admins.mockReturnValue(new Subject());
      const listed = vi.fn();
      users.users(ME, FIRST).subscribe(listed);

      await vi.advanceTimersByTimeAsync(4_900);
      expect(listed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);

      expect(listed).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
    });

    const MAS_USER = {
      id: '1',
      admin: false,
      locked: false,
      deactivated: false,
    };

    it.each([
      ['neither', {}, {}, { locked: false, deactivated: false }],
      ['Synapse', { locked: true }, {}, { locked: true, deactivated: false }],
      [
        'Synapse',
        { deactivated: true },
        {},
        { locked: false, deactivated: true },
      ],
      ['MAS', {}, { locked: true }, { locked: true, deactivated: false }],
      ['MAS', {}, { deactivated: true }, { locked: false, deactivated: true }],
    ])(
      'shows a user locked or deactivated as %s says: %o %o',
      async (_who, synapse, mas, expected) => {
        const { users, find } = setup(
          { ...RAW_USER, locked: false, ...synapse },
          {},
        );
        find.mockReturnValue(of({ ...MAS_USER, admin: true, ...mas }));

        expect(await firstValueFrom(users.user(ME, DEALS))).toMatchObject({
          ...expected,
          admin: true,
          manageable: 'yes',
        });
        expect(find).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      },
    );

    it("keeps the homeserver's answer about a user the sign-in service does not know", async () => {
      const { users } = setup(RAW_USER, {});

      expect(await firstValueFrom(users.user(ME, DEALS))).toMatchObject({
        userId: DEALS,
        locked: true,
        manageable: 'unknown',
      });
    });

    describe('about a user the homeserver does not have', () => {
      const missing = throwError(() => new ServerAdminError('not-found'));

      it('does not say so while the sign-in service has them', async () => {
        const { users, get, find } = setup({}, {});
        get.mockReturnValue(missing);
        find.mockReturnValue(of(MAS_USER));

        const failure = await firstValueFrom(users.user(ME, DEALS)).catch(
          (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toBeInstanceOf(ServerAdminError);
      });

      it.each([
        ['does not either', of(null)],
        ['cannot say', throwError(() => new NoMasInterfaceError())],
      ])('says so when the sign-in service %s', async (_case, answer) => {
        const { users, get, find } = setup({}, {});
        get.mockReturnValue(missing);
        find.mockReturnValue(answer);

        await expect(firstValueFrom(users.user(ME, DEALS))).rejects.toEqual(
          new ServerAdminError('not-found'),
        );
      });
    });

    it('waits 10 s for the sign-in service about a user, and no longer', async () => {
      vi.useFakeTimers();
      const warn = silenceWarnings();
      const { users, find } = setup(RAW_USER, {});
      find.mockReturnValue(new Subject());
      const shown = vi.fn();
      users.user(ME, DEALS).subscribe(shown);

      await vi.advanceTimersByTimeAsync(9_900);
      expect(shown).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);

      expect(shown).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ userId: DEALS, manageable: 'unreachable' }),
      );
      expect(warn).toHaveBeenCalledOnce();
    });

    it('logs nothing about a sign-in service without an admin interface', async () => {
      const warn = silenceWarnings();
      const { users, find, admins } = setup({ ...RAW_USER, users: [] }, {});
      const missing = throwError(() => new NoMasInterfaceError());
      find.mockReturnValue(missing);
      admins.mockReturnValue(missing);

      expect(await firstValueFrom(users.user(ME, DEALS))).toHaveProperty(
        'manageable',
        'unreachable',
      );
      await firstValueFrom(users.users(ME, FIRST));

      expect(warn).not.toHaveBeenCalled();
    });

    it("keeps the homeserver's answer when the sign-in service can't be reached, and logs why", async () => {
      const warn = silenceWarnings();
      const { users, find } = setup(RAW_USER, {});
      find.mockReturnValue(throwError(() => new Error(`about ${DEALS}`)));

      expect(await firstValueFrom(users.user(ME, DEALS))).toMatchObject({
        userId: DEALS,
        locked: true,
        manageable: 'unreachable',
      });
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/deals|me:hs/);
    });

    it('changes accounts through the sign-in service', async () => {
      const masAccounts = {
        create: vi.fn(() => of({ kind: 'taken' as const })),
        reactivate: vi.fn(() => of('already-active' as const)),
        setLocked: vi.fn(() => of(undefined)),
        resetPassword: vi.fn(() => of('devices-remain' as const)),
        deactivate: vi.fn(() => of(undefined)),
        signOutDevices: vi.fn(() => of('may-return' as const)),
      };
      const { users, get, send } = setup({}, {}, masAccounts);
      const account = { username: 'lena', displayName: '', password: null };
      const change = { newPassword: 'pw', signOutDevices: true };

      await firstValueFrom(users.create(ME, account));
      await firstValueFrom(users.reactivate(ME, DEALS, null));
      await firstValueFrom(users.setLocked(ME, DEALS, true));
      expect(await firstValueFrom(users.resetPassword(ME, DEALS, change))).toBe(
        'devices-remain',
      );
      await firstValueFrom(users.deactivate(ME, DEALS));
      expect(await firstValueFrom(users.signOutDevices(ME, DEALS, ['A']))).toBe(
        'may-return',
      );

      expect(masAccounts.create).toHaveBeenCalledWith(ME, account);
      expect(masAccounts.reactivate).toHaveBeenCalledWith(ME, DEALS, null);
      expect(masAccounts.setLocked).toHaveBeenCalledWith(ME, DEALS, true);
      expect(masAccounts.resetPassword).toHaveBeenCalledWith(ME, DEALS, change);
      expect(masAccounts.deactivate).toHaveBeenCalledWith(ME, DEALS);
      expect(masAccounts.signOutDevices).toHaveBeenCalledWith(ME, DEALS, ['A']);
      expect(get).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('creates and reactivates the same account one at a time', () => {
      const answer$ = new Subject<never>();
      const masAccounts = {
        create: vi.fn(() => answer$),
        reactivate: vi.fn(() => answer$),
      };
      const { users } = setup({}, {}, masAccounts);
      const account = { username: 'lena', displayName: '', password: 'pw' };
      const [again, reactivated] = [vi.fn(), vi.fn()];

      users.create(ME, account).subscribe();
      users.create(ME, account).subscribe(again);
      users.reactivate(ME, '@Lena:hs', 'pw').subscribe(reactivated);
      expect(again).toHaveBeenCalledExactlyOnceWith({ kind: 'under-way' });
      expect(reactivated).toHaveBeenCalledExactlyOnceWith('under-way');

      answer$.complete();
      users.reactivate(ME, '@Lena:hs', 'pw').subscribe();

      expect(masAccounts.create).toHaveBeenCalledOnce();
      expect(masAccounts.reactivate).toHaveBeenCalledOnce();
    });

    it('fails as a whole when the homeserver does not answer', async () => {
      const { users, get } = setup({}, {});
      const missing = new ServerAdminError('not-found');
      get.mockReturnValue(throwError(() => missing));

      await expect(firstValueFrom(users.user(ME, DEALS))).rejects.toBe(missing);
    });
  });

  it('asks no sign-in service without a separate admin access', async () => {
    const { users, get, find, admins } = setup({ ...RAW_USER, users: [] });

    await firstValueFrom(users.user(ME, DEALS));
    await firstValueFrom(
      users.users(ME, { search: '', deactivated: false, from: null }),
    );

    expect(get).toHaveBeenCalledTimes(2);
    expect(find).not.toHaveBeenCalled();
    expect(admins).not.toHaveBeenCalled();
  });

  it('lists devices, newest first and never-seen last', async () => {
    const { users, get } = setup({
      devices: [
        { device_id: 'NEVER', display_name: '', last_seen_ts: null },
        {
          device_id: 'OLD',
          display_name: ' \u200b',
          last_seen_ts: 1_700_000_000_000,
        },
        {
          device_id: 'NEW',
          display_name: 'Phone',
          last_seen_ts: 1_800_000_000_000,
        },
      ],
    });
    const unseen = { name: null, lastSeenAt: null };

    expect(await firstValueFrom(users.devices(ME, DEALS))).toEqual([
      {
        deviceId: 'NEW',
        name: 'Phone',
        lastSeenAt: 1_800_000_000_000,
      },
      { ...unseen, deviceId: 'OLD', lastSeenAt: 1_700_000_000_000 },
      { ...unseen, deviceId: 'NEVER' },
    ]);
    expect(get).toHaveBeenCalledExactlyOnceWith(
      ME,
      `/v2/users/${DEALS_PATH}/devices`,
    );
  });

  it('locks a user it has just read, sending only the lock', async () => {
    const { users, get, send } = setup(RAW_USER);

    expect(
      await firstValueFrom(users.setLocked(ME, DEALS, true)),
    ).toBeUndefined();
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, `/v2/users/${DEALS_PATH}`);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      `/v2/users/${DEALS_PATH}`,
      { locked: true },
    );
  });

  it('never locks a user who is not there, which would create them', async () => {
    const { users, get, send } = setup();
    const missing = new ServerAdminError('not-found');
    get.mockReturnValue(throwError(() => missing));

    await expect(
      firstValueFrom(users.setLocked(ME, DEALS, true)),
    ).rejects.toEqual(new ChangeNotSentError(missing));
    expect(send).not.toHaveBeenCalled();
  });

  it('does not say that a lock was never sent when its own answer is lost', async () => {
    const { users, send } = setup(RAW_USER);
    const lost = new TypeError('Failed to fetch');
    send.mockReturnValue(throwError(() => lost));

    await expect(firstValueFrom(users.setLocked(ME, DEALS, true))).rejects.toBe(
      lost,
    );
  });

  it.each([
    [
      'resets a password',
      (users: ServerAdminUsersService) =>
        users.resetPassword(ME, DEALS, {
          newPassword: 'hunter2',
          signOutDevices: false,
        }),
      'POST',
      `/v1/reset_password/${DEALS_PATH}`,
      { new_password: 'hunter2', logout_devices: false },
      'reset',
    ],
    [
      'signs out devices',
      (users: ServerAdminUsersService) =>
        users.signOutDevices(ME, DEALS, ['A', 'B']),
      'POST',
      `/v2/users/${DEALS_PATH}/delete_devices`,
      { devices: ['A', 'B'] },
      'signed-out',
    ],
    [
      'deactivates without erasing',
      (users: ServerAdminUsersService) => users.deactivate(ME, DEALS),
      'POST',
      `/v1/deactivate/${DEALS_PATH}`,
      { erase: false },
    ],
  ])('%s', async (_name, command, method, path, body, answer?: string) => {
    const { users, send } = setup();
    const changed: Observable<unknown> = command(users);

    expect(await firstValueFrom(changed)).toBe(answer);
    expect(send).toHaveBeenCalledExactlyOnceWith(ME, method, path, body);
  });

  const NEW_ACCOUNT = { username: 'lena', displayName: '', password: ' pw ' };

  it('creates an account once its name is known to be free', async () => {
    const { users, get, send } = setup({ available: true });
    const account = { ...NEW_ACCOUNT, username: 'a/b+c' };

    expect(await firstValueFrom(users.create(ME, account))).toEqual({
      kind: 'created',
      userId: '@a/b+c:hs',
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/username_available', {
      username: 'a/b+c',
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      '/v2/users/%40a%2Fb%2Bc%3Ahs',
      { password: ' pw ' },
    );
  });

  it("creates on the admin's own server, port and capitals included", async () => {
    const { users } = setup({ available: true });

    expect(
      await firstValueFrom(users.create('@me:HS.example:8448', NEW_ACCOUNT)),
    ).toEqual({ kind: 'created', userId: '@lena:HS.example:8448' });
  });

  it('sends the display name of a new account', async () => {
    const { users, send } = setup({ available: true });

    await firstValueFrom(
      users.create(ME, { ...NEW_ACCOUNT, displayName: 'Lena' }),
    );

    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      '/v2/users/%40lena%3Ahs',
      { password: ' pw ', displayname: 'Lena' },
    );
  });

  it('does not say that an account was never created when its own answer is lost', async () => {
    const { users, send } = setup({ available: true });
    const lost = new TypeError('Failed to fetch');
    send.mockReturnValue(throwError(() => lost));

    await expect(firstValueFrom(users.create(ME, NEW_ACCOUNT))).rejects.toBe(
      lost,
    );
  });

  const refusal = (status: number, errcode?: string) =>
    new MatrixError({ errcode }, status);

  it('takes a name the server calls unavailable for taken', async () => {
    const { users, send } = setup({ available: false });

    expect(await firstValueFrom(users.create(ME, NEW_ACCOUNT))).toEqual({
      kind: 'taken',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['taken', 400, 'M_USER_IN_USE'],
    ['refused', 400, 'M_INVALID_USERNAME'],
    ['refused', 400, 'M_EXCLUSIVE'],
    ['refused', 409, 'M_UNKNOWN'],
  ])('answers %s to %i %s and creates nothing', async (kind, status, code) => {
    const { users, get, send } = setup();
    get.mockReturnValue(throwError(() => refusal(status, code)));

    expect(await firstValueFrom(users.create(ME, NEW_ACCOUNT))).toEqual({
      kind,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['the sign-in is refused', refusal(401, 'M_UNKNOWN_TOKEN')],
    ['the admin is refused', refusal(403, 'M_FORBIDDEN')],
    ['the server is busy', refusal(429, 'M_LIMIT_EXCEEDED')],
    ['the server cannot ask', new ServerAdminError('unsupported')],
    ['the connection fails', new ConnectionError('offline')],
    ['a proxy fails', refusal(502)],
    ['the server fails', refusal(500, 'M_UNKNOWN')],
  ])('creates nothing when %s', async (_why, failure) => {
    const { users, get, send } = setup();
    get.mockReturnValue(throwError(() => failure));

    await expect(firstValueFrom(users.create(ME, NEW_ACCOUNT))).rejects.toEqual(
      new ChangeNotSentError(failure),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it.each([{}, { available: 'true' }])(
    'creates nothing on the answer %o',
    async (answer) => {
      const { users, send } = setup(answer);

      await expect(
        firstValueFrom(users.create(ME, NEW_ACCOUNT)),
      ).rejects.toEqual(
        new ChangeNotSentError(new ServerAdminError('unsupported')),
      );
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('reactivates a deactivated user it has just read', async () => {
    const { users, get, send } = setup({ ...RAW_USER, deactivated: true });

    expect(await firstValueFrom(users.reactivate(ME, DEALS, ' pw '))).toBe(
      'reactivated',
    );
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, `/v2/users/${DEALS_PATH}`);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'PUT',
      `/v2/users/${DEALS_PATH}`,
      { deactivated: false, password: ' pw ' },
    );
  });

  it('leaves the password of an active user alone', async () => {
    const { users, send } = setup(RAW_USER);

    expect(await firstValueFrom(users.reactivate(ME, DEALS, 'pw'))).toBe(
      'already-active',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('never reactivates a user it could not read', async () => {
    const { users, get, send } = setup();
    const missing = new ServerAdminError('not-found');
    get.mockReturnValue(throwError(() => missing));

    await expect(
      firstValueFrom(users.reactivate(ME, DEALS, 'pw')),
    ).rejects.toEqual(new ChangeNotSentError(missing));
    expect(send).not.toHaveBeenCalled();
  });

  it('takes a name for taken when the server says so only as it creates', async () => {
    const { users, send } = setup({ available: true });
    send.mockReturnValue(throwError(() => refusal(400, 'M_USER_IN_USE')));

    expect(await firstValueFrom(users.create(ME, NEW_ACCOUNT))).toEqual({
      kind: 'taken',
    });
  });

  it('fails when the server refuses anything but the name as it creates', async () => {
    const { users, send } = setup({ available: true });
    const failure = refusal(400, 'M_WEAK_PASSWORD');
    send.mockReturnValue(throwError(() => failure));

    await expect(firstValueFrom(users.create(ME, NEW_ACCOUNT))).rejects.toBe(
      failure,
    );
  });

  const create = (
    users: ServerAdminUsersService,
    username: string,
  ): Observable<unknown> => users.create(ME, { ...NEW_ACCOUNT, username });
  const reactivate = (
    users: ServerAdminUsersService,
    username: string,
  ): Observable<unknown> => users.reactivate(ME, `@${username}:hs`, 'pw');

  describe.each([
    {
      name: 'create',
      command: create,
      goAhead: { available: true },
      underWay: { kind: 'under-way' },
    },
    {
      name: 'reactivate',
      command: reactivate,
      goAhead: { ...RAW_USER, deactivated: true },
      underWay: 'under-way',
    },
  ])('$name, run twice', ({ command, goAhead, underWay }) => {
    it('sends one request for an account until it is answered', () => {
      const { users, get, send } = setup();
      const read$ = new Subject<object>();
      get.mockReturnValue(read$);
      send.mockReturnValue(new Subject<object>());
      const [first, second, third] = [vi.fn(), vi.fn(), vi.fn()];
      command(users, 'lena'); // Cold, so it holds nothing up.

      command(users, 'lena').subscribe(first);
      command(users, 'lena').subscribe(second);
      expect(second).toHaveBeenCalledExactlyOnceWith(underWay);

      read$.next(goAhead);
      command(users, 'lena').subscribe(third);
      expect(third).toHaveBeenCalledExactlyOnceWith(underWay);
      expect(first).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
    });

    it.each([
      ['success', of({})],
      ['a failure', throwError(() => new ConnectionError('offline'))],
    ])('sends another after %s', (_outcome, answer) => {
      const { users, send } = setup(goAhead);
      send.mockReturnValue(answer as Observable<object>);
      const ignore = { error: () => undefined };

      command(users, 'lena').subscribe(ignore);
      command(users, 'lena').subscribe(ignore);

      expect(send).toHaveBeenCalledTimes(2);
    });

    it('does not hold up another account', () => {
      const { users, send } = setup(goAhead);
      send.mockReturnValue(new Subject<object>());

      command(users, 'lena').subscribe();
      command(users, 'bob').subscribe();

      expect(send).toHaveBeenCalledTimes(2);
    });
  });

  it('does not create and reactivate the same account at once, however its ID is written', () => {
    const { users, get } = setup();
    get.mockReturnValue(new Subject<object>());
    const answer = vi.fn();

    create(users, 'lena').subscribe();
    reactivate(users, 'Lena').subscribe(answer);

    expect(answer).toHaveBeenCalledExactlyOnceWith('under-way');
    expect(get).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'suspends',
      (u: ServerAdminUsersService): Observable<unknown> =>
        u.setSuspended(ME, ME, true),
    ],
    ['locks', (u: ServerAdminUsersService) => u.setLocked(ME, ME, true)],
    [
      'resets the password of',
      (u: ServerAdminUsersService) =>
        u.resetPassword(ME, ME, {
          newPassword: 'hunter2',
          signOutDevices: true,
        }),
    ],
    [
      'signs out the devices of',
      (u: ServerAdminUsersService) => u.signOutDevices(ME, ME, ['A']),
    ],
    ['deactivates', (u: ServerAdminUsersService) => u.deactivate(ME, ME)],
    [
      'reactivates',
      (u: ServerAdminUsersService) => u.reactivate(ME, ME, 'hunter2'),
    ],
  ])('never %s the acting account itself', async (_name, command) => {
    const { users, get, send } = setup();

    await expect(firstValueFrom(command(users))).rejects.toEqual(
      new ServerAdminError('own-account'),
    );
    expect(get).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the new password out of a failed reset and the client log', async () => {
    const log = vi.fn();
    const logger = {
      trace: log,
      debug: log,
      info: log,
      warn: log,
      error: log,
      getChild: () => logger,
    };
    const fetchFn = vi.fn(async () =>
      Response.json(
        { errcode: 'M_WEAK_PASSWORD', error: 'Too weak' },
        { status: 400 },
      ),
    );
    const client = createClient({
      baseUrl: 'https://hs.example',
      accessToken: 'token',
      fetchFn,
      logger,
    });
    TestBed.configureTestingModule({
      providers: [
        MockProvider(MatrixClientService, { clientFor: () => client }),
        MockProvider(ServerAdminAccessService),
        MockProvider(ServerAdminSessionsService, {
          clientFor: () => client,
          sessionOf: () => null,
        }),
      ],
    });

    const error = await firstValueFrom(
      TestBed.inject(ServerAdminUsersService).resetPassword(ME, DEALS, {
        newPassword: 'hunter2',
        signOutDevices: true,
      }),
    ).catch((e: unknown) => e as MatrixError);

    expect(error).toBeInstanceOf(MatrixError);
    expect(fetchFn).toHaveBeenCalledOnce();
    const { message, stack } = error as MatrixError;
    expect(
      JSON.stringify([message, stack, error, log.mock.calls]),
    ).not.toContain('hunter2');
  });
});
