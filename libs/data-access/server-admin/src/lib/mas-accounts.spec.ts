import { TestBed } from '@angular/core/testing';
import { ConnectionError, HTTPError, MatrixError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import {
  NEVER,
  Observable,
  Subject,
  defer,
  firstValueFrom,
  of,
  throwError,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MasAccounts } from './mas-accounts';
import { MasAdminRequests } from './mas-admin-requests.service';
import { MasUserSessions, type SessionsAnswer } from './mas-user-sessions';
import { MasUsers, type MasUser } from './mas-users';
import {
  ChangeNotConfirmedError,
  ChangeNotSentError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:hs';
const DEALS = '@deals/x:hs';
const DEALS_PATH = '/v2/users/%40deals%2Fx%3Ahs';
const LENA = '@lena:hs';
const LENA_PATH = '/v2/users/%40lena%3Ahs';
const MAS_DEALS: MasUser = {
  id: '01ID',
  admin: false,
  locked: false,
  deactivated: false,
};
const LOST = new ConnectionError('offline');
const NOT_FOUND = new ServerAdminError('not-found');
/** The service's own answer to a request it couldn't do. */
const MAS_500 = new MatrixError({ errors: [{ title: 'x' }] } as never, 500);
const PROXY_502 = new HTTPError('x', 502);

const failing = (error: unknown): Observable<never> => throwError(() => error);
const finished = <T>(change: Observable<T>) => firstValueFrom(change);
const failed = (change: Observable<unknown>) =>
  firstValueFrom(change).then(
    () => expect.fail('It succeeded.'),
    (error: unknown) => error,
  );

function setup() {
  /** Every request, in the order sent. */
  const sent: unknown[][] = [];
  const homeserver = new Map<string, unknown>([
    [DEALS_PATH, { name: DEALS }],
    [`${DEALS_PATH}/devices`, { devices: [] }],
    [LENA_PATH, { name: LENA }],
    ['/v1/username_available', { available: true }],
  ]);
  const requests = {
    get: vi.fn((_accountId: string, path: string): Observable<unknown> => {
      return defer(() => {
        sent.push(['GET', path]);
        return of(homeserver.get(path));
      });
    }),
    send: vi.fn(
      (
        _accountId: string,
        method: string,
        path: string,
        body?: object,
      ): Observable<unknown> => {
        return defer(() => {
          sent.push([method, path, body]);
          return of({});
        });
      },
    ),
  };
  const answers = new Map<string, Observable<unknown>>([
    ['/users', of({ data: { id: '02ID' } })],
  ]);
  const mas = {
    post: vi.fn(
      (
        _accountId: string,
        path: string,
        body?: object,
      ): Observable<unknown> => {
        return defer(() => {
          sent.push(['MAS', path, body]);
          return answers.get(path) ?? of(undefined);
        });
      },
    ),
  };
  const find = vi.fn((): Observable<MasUser | null> =>
    defer(() => {
      sent.push(['MAS find']);
      return of(MAS_DEALS);
    }),
  );
  const endAll = vi.fn((_accountId: string, masId: string) =>
    defer(() => {
      sent.push(['MAS end all', masId]);
      return of<Exclude<SessionsAnswer, 'unknown-account'>>('ended');
    }),
  );
  const endDevices = vi.fn(
    (_accountId: string, userId: string, deviceIds: readonly string[]) =>
      defer(() => {
        sent.push(['MAS end devices', userId, deviceIds]);
        return of<SessionsAnswer>('ended');
      }),
  );
  let hasAccess = true;
  const ended$ = new Subject<string>();
  TestBed.configureTestingModule({
    providers: [
      MockProvider(ServerAdminRequests, requests as never),
      MockProvider(MasAdminRequests, mas as never),
      MockProvider(MasUsers, { find }),
      MockProvider(MasUserSessions, { endAll, endDevices }),
      MockProvider(ServerAdminSessionsService, {
        sessionOf: () => (hasAccess ? ({} as never) : null),
        ended$,
      }),
    ],
  });
  return {
    accounts: TestBed.inject(MasAccounts),
    sent,
    homeserver,
    requests,
    answers,
    mas,
    find,
    endAll,
    endDevices,
    endAccess: () => {
      hasAccess = false;
      ended$.next(ME);
    },
  };
}

describe('MasAccounts', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  describe('sends, in order,', () => {
    it.each([
      [true, 'lock'],
      [false, 'unlock'],
    ])('a lock: %s', async (locked, action) => {
      const { accounts, sent, homeserver } = setup();
      homeserver.set(DEALS_PATH, { name: DEALS, locked });

      const change = accounts.setLocked(ME, DEALS, locked);
      expect(sent).toEqual([]);

      expect(await finished(change)).toBeUndefined();
      expect(sent).toEqual([
        ['MAS find'],
        ['MAS', `/users/01ID/${action}`, undefined],
        ['GET', DEALS_PATH],
      ]);
    });

    it('a deactivation, which never erases what the person sent', async () => {
      const { accounts, sent, homeserver } = setup();
      homeserver.set(DEALS_PATH, { name: DEALS, deactivated: true });

      expect(await finished(accounts.deactivate(ME, DEALS))).toBeUndefined();
      expect(sent).toEqual([
        ['MAS find'],
        ['MAS', '/users/01ID/deactivate', { skip_erase: true }],
        ['GET', DEALS_PATH],
      ]);
    });

    it('a password alone', async () => {
      const { accounts, sent } = setup();

      expect(
        await finished(
          accounts.resetPassword(ME, DEALS, {
            newPassword: ' pw ',
            signOutDevices: false,
          }),
        ),
      ).toBe('reset');
      expect(sent).toEqual([
        ['MAS find'],
        ['MAS', '/users/01ID/set-password', { password: ' pw ' }],
      ]);
    });

    it('a password and the end of every device', async () => {
      const { accounts, sent, homeserver } = setup();
      homeserver.set(`${DEALS_PATH}/devices`, {
        devices: [{ device_id: 'A' }, { device_id: 'B' }],
      });

      expect(await finished(reset(accounts))).toBe('reset');
      expect(sent).toEqual([
        ['MAS find'],
        ['MAS', '/users/01ID/set-password', { password: 'pw' }],
        // First, or the service could tell the homeserver to add the devices again.
        ['MAS end all', '01ID'],
        ['GET', `${DEALS_PATH}/devices`],
        ['POST', `${DEALS_PATH}/delete_devices`, { devices: ['A', 'B'] }],
      ]);
    });

    it.each([
      ['pw', [['MAS', '/users/01ID/set-password', { password: 'pw' }]]],
      [null, []],
    ])('a reactivation with the password %s', async (password, first) => {
      const { accounts, sent, homeserver, find, answers } = setup();
      homeserver.set(DEALS_PATH, { name: DEALS, deactivated: true });
      find.mockReturnValue(of({ ...MAS_DEALS, deactivated: true }));
      const reactivated$ = new Subject<void>();
      answers.set('/users/01ID/reactivate', reactivated$);

      const change = finished(accounts.reactivate(ME, DEALS, password));
      homeserver.set(DEALS_PATH, { name: DEALS, deactivated: false });
      reactivated$.next();

      expect(await change).toBe('reactivated');
      expect(sent).toEqual([
        ['GET', DEALS_PATH],
        ...first,
        ['MAS', '/users/01ID/reactivate', undefined],
        ['GET', DEALS_PATH],
      ]);
    });

    it.each([
      ['Lena', 'pw', { username: 'lena', displayname: 'Lena' }],
      ['', 'pw', { username: 'lena' }],
      ['', null, { username: 'lena' }],
    ])(
      'an account named "%s", password %s',
      async (displayName, password, body) => {
        const { accounts, sent } = setup();

        expect(
          await finished(
            accounts.create(ME, { username: 'lena', displayName, password }),
          ),
        ).toEqual({ kind: 'created', userId: LENA });
        expect(sent).toEqual([
          ['GET', '/v1/username_available'],
          ['MAS', '/users', body],
          ...(password === null
            ? []
            : [['MAS', '/users/02ID/set-password', { password }]]),
          ['GET', LENA_PATH],
        ]);
      },
    );
  });

  const lock = (accounts: MasAccounts) => accounts.setLocked(ME, DEALS, true);
  const reset = (accounts: MasAccounts, userId = DEALS) =>
    accounts.resetPassword(ME, userId, {
      newPassword: 'pw',
      signOutDevices: true,
    });
  const NEW_ACCOUNT = { username: 'lena', displayName: '', password: 'pw' };

  it.each<
    [string, (accounts: MasAccounts, userId: string) => Observable<unknown>]
  >([
    ['lock', (a, id) => a.setLocked(ME, id, true)],
    ['reset', reset],
    ['deactivate', (a, id) => a.deactivate(ME, id)],
    ['reactivate', (a, id) => a.reactivate(ME, id, 'pw')],
  ])(
    '%s: changes nobody unknown, and not the acting account',
    async (_name, change) => {
      const { accounts, find, mas, requests } = setup();

      expect(await failed(change(accounts, ME))).toEqual(
        new ServerAdminError('own-account'),
      );
      expect(find).not.toHaveBeenCalled();
      expect(requests.get).not.toHaveBeenCalled();

      find.mockReturnValue(failing(LOST));
      expect(await failed(change(accounts, DEALS))).toEqual(
        new ChangeNotSentError(LOST),
      );
      find.mockReturnValue(of(null));
      const unknown = await failed(change(accounts, DEALS));
      expect(unknown).toEqual(new ChangeNotSentError(NOT_FOUND));
      expect(unknown).toHaveProperty('cause', NOT_FOUND);

      expect(mas.post).not.toHaveBeenCalled();
      expect(requests.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a refusal', new ServerAdminError('refused')],
    ['a server error', PROXY_502],
    ['a lost connection', LOST],
  ])('passes %s of a lock on, and waits for nothing', async (_name, error) => {
    const { accounts, answers, requests } = setup();
    answers.set('/users/01ID/lock', failing(error));

    expect(await failed(lock(accounts))).toBe(error);
    expect(requests.get).not.toHaveBeenCalled();
  });

  describe('waiting for the homeserver', () => {
    const NOT_YET = of({ name: DEALS, locked: false });
    const LOCKED = of({ name: DEALS, locked: true });

    it('succeeds when it agrees at the third read, although the second failed', async () => {
      const { accounts, requests, mas } = setup();
      requests.get
        .mockReturnValueOnce(NOT_YET)
        .mockReturnValueOnce(failing(PROXY_502))
        .mockReturnValueOnce(LOCKED);
      const done = vi.fn();
      lock(accounts).subscribe({ complete: done });
      expect(requests.get).toHaveBeenCalledOnce();

      await vi.advanceTimersByTimeAsync(1_000);
      expect(requests.get).toHaveBeenCalledTimes(2);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(done).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(requests.get).toHaveBeenCalledTimes(3);
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it('says it is uncertain when it never agrees', async () => {
      const { accounts, requests, mas } = setup();
      requests.get.mockReturnValue(NOT_YET);
      const failure = failed(lock(accounts));

      await vi.advanceTimersByTimeAsync(10_000);

      expect(await failure).toBeInstanceOf(ChangeNotConfirmedError);
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it('is not held up by a read that hangs', async () => {
      const { accounts, requests } = setup();
      requests.get.mockReturnValueOnce(NEVER).mockReturnValueOnce(LOCKED);
      const done = vi.fn();
      lock(accounts).subscribe({ complete: done });

      await vi.advanceTimersByTimeAsync(1_000);

      expect(done).toHaveBeenCalledOnce();
    });

    it('stops at once, and reads nothing more, when the access ends', async () => {
      const { accounts, requests, endAccess } = setup();
      requests.get.mockReturnValue(NOT_YET);
      const failure = failed(lock(accounts));

      endAccess();

      expect(await failure).toBeInstanceOf(ChangeNotConfirmedError);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(requests.get).toHaveBeenCalledOnce();
    });

    it('reads nothing when the access ended before the change was answered', async () => {
      const { accounts, answers, requests, endAccess } = setup();
      const locked$ = new Subject<void>();
      answers.set('/users/01ID/lock', locked$);
      const failure = failed(lock(accounts));

      endAccess();
      locked$.next();

      expect(await failure).toBeInstanceOf(ChangeNotConfirmedError);
      expect(requests.get).not.toHaveBeenCalled();
    });

    it('ends after 10 s although every read hangs', async () => {
      const { accounts, requests } = setup();
      requests.get.mockReturnValue(NEVER);
      const failure = failed(lock(accounts));

      await vi.advanceTimersByTimeAsync(10_000);

      expect(await failure).toBeInstanceOf(ChangeNotConfirmedError);
    });
  });

  describe('resetting a password', () => {
    it('signs nobody out when the password was refused', async () => {
      const { accounts, answers, requests, endAll } = setup();
      const weak = new ServerAdminError('weak-password');
      answers.set('/users/01ID/set-password', failing(weak));

      expect(await failed(reset(accounts))).toBe(weak);
      expect(requests.get).not.toHaveBeenCalled();
      expect(endAll).not.toHaveBeenCalled();
    });

    it('signs out no devices when there are none', async () => {
      const { accounts, requests } = setup();

      expect(await finished(reset(accounts))).toBe('reset');
      expect(requests.send).not.toHaveBeenCalled();
    });

    it('signs the devices out, but says that they remain, when not every session ended', async () => {
      const { accounts, homeserver, requests, endAll } = setup();
      homeserver.set(`${DEALS_PATH}/devices`, {
        devices: [{ device_id: 'A' }],
      });
      endAll.mockReturnValue(of('failed'));

      expect(await finished(reset(accounts))).toBe('devices-remain');
      expect(requests.send).toHaveBeenCalledOnce();
    });

    it("says that devices remain when they couldn't be read", async () => {
      const { accounts, requests } = setup();
      requests.get.mockReturnValue(failing(LOST));

      expect(await finished(reset(accounts))).toBe('devices-remain');
      expect(requests.send).not.toHaveBeenCalled();
    });

    it("says that devices remain when they couldn't be signed out", async () => {
      const { accounts, homeserver, requests } = setup();
      homeserver.set(`${DEALS_PATH}/devices`, {
        devices: [{ device_id: 'A' }],
      });
      requests.send.mockReturnValue(failing(LOST));

      expect(await finished(reset(accounts))).toBe('devices-remain');
    });
  });

  describe('signing out devices', () => {
    const signOut = (accounts: MasAccounts, userId = DEALS) =>
      accounts.signOutDevices(ME, userId, ['A', 'B']);
    const DELETED = [
      'POST',
      `${DEALS_PATH}/delete_devices`,
      { devices: ['A', 'B'] },
    ];

    it('ends their sessions before the homeserver signs them out', async () => {
      const { accounts, sent } = setup();

      expect(await finished(signOut(accounts))).toBe('signed-out');
      expect(sent).toEqual([['MAS end devices', DEALS, ['A', 'B']], DELETED]);
    });

    it.each([
      ['unknown-account', 'signed-out'],
      ['failed', 'may-return'],
    ] as const)(
      'signs them out also when their sessions are: %s',
      async (sessions, answer) => {
        const { accounts, sent, endDevices } = setup();
        endDevices.mockReturnValue(of(sessions));

        expect(await finished(signOut(accounts))).toBe(answer);
        expect(sent).toEqual([DELETED]);
      },
    );

    it.each(['ended', 'failed'] as const)(
      'is uncertain when the homeserver fails after the sessions: %s',
      async (sessions) => {
        const { accounts, requests, endDevices } = setup();
        endDevices.mockReturnValue(of(sessions));
        requests.send.mockReturnValue(failing(new ServerAdminError('refused')));

        expect(await failed(signOut(accounts))).toEqual(
          new ChangeNotConfirmedError(),
        );
      },
    );

    it('passes on why the homeserver failed for an account only it knows', async () => {
      const { accounts, requests, endDevices } = setup();
      endDevices.mockReturnValue(of('unknown-account'));
      requests.send.mockReturnValue(failing(LOST));

      expect(await failed(signOut(accounts))).toBe(LOST);
    });

    it('never signs out the acting admin', async () => {
      const { accounts, sent } = setup();

      expect(await failed(signOut(accounts, ME))).toEqual(
        new ServerAdminError('own-account'),
      );
      expect(sent).toEqual([]);
    });
  });

  describe('reactivating', () => {
    function setupDeactivated() {
      const parts = setup();
      parts.find.mockReturnValue(of({ ...MAS_DEALS, deactivated: true }));
      return parts;
    }
    const reactivate = (accounts: MasAccounts) =>
      accounts.reactivate(ME, DEALS, 'pw');

    it('sends nothing for an account that is active in both systems', async () => {
      const { accounts, mas } = setup();

      expect(await finished(reactivate(accounts))).toBe('already-active');
      expect(mas.post).not.toHaveBeenCalled();
    });

    it('goes on when only the sign-in service has it deactivated', async () => {
      const { accounts, mas } = setupDeactivated();

      expect(await finished(reactivate(accounts))).toBe('reactivated');
      expect(mas.post).toHaveBeenCalledTimes(2);
    });

    it('goes on when only the homeserver has it deactivated', async () => {
      const { accounts, mas, requests } = setup();
      requests.get.mockReturnValueOnce(of({ name: DEALS, deactivated: true }));

      expect(await finished(reactivate(accounts))).toBe('reactivated');
      expect(mas.post).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['no answer', failing(LOST), LOST],
      ['nothing', of(null), expect.any(TypeError)],
    ])(
      'sends nothing when the homeserver gives %s about it',
      async (_, answer, cause) => {
        const { accounts, mas, requests } = setup();
        requests.get.mockReturnValue(answer);

        const failure = await failed(reactivate(accounts));

        expect(failure).toBeInstanceOf(ChangeNotSentError);
        expect(failure).toHaveProperty('cause', cause);
        expect(mas.post).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a weak password', new ServerAdminError('weak-password')],
      ['a server error', MAS_500],
      ['a lost connection', LOST],
    ])('leaves it deactivated after %s', async (_name, cause) => {
      const { accounts, answers, mas } = setupDeactivated();
      answers.set('/users/01ID/set-password', failing(cause));

      const failure = await failed(reactivate(accounts));

      expect(failure).toBeInstanceOf(ChangeNotSentError);
      expect(failure).toHaveProperty('cause', cause);
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it.each([
      ['a 500 of the service', MAS_500],
      ['a 404 of the service', NOT_FOUND],
      ['a refusal', new ServerAdminError('refused')],
    ])('is refused after %s', async (_name, error) => {
      const { accounts, answers } = setupDeactivated();
      answers.set('/users/01ID/reactivate', failing(error));

      const failure = await failed(reactivate(accounts));

      expect(failure).toBeInstanceOf(ServerAdminError);
      expect(failure).toHaveProperty('failure', 'refused');
    });

    it.each([
      ['a lost connection', LOST],
      ["a proxy's error", PROXY_502],
    ])('stays uncertain after %s', async (_name, error) => {
      const { accounts, answers } = setupDeactivated();
      answers.set('/users/01ID/reactivate', failing(error));

      expect(await failed(reactivate(accounts))).toBe(error);
    });
  });

  describe('creating an account', () => {
    it('asks the sign-in service nothing about a name the homeserver refuses', async () => {
      const { accounts, homeserver, mas, requests } = setup();
      homeserver.set('/v1/username_available', { available: false });
      expect(await finished(accounts.create(ME, NEW_ACCOUNT))).toEqual({
        kind: 'taken',
      });

      requests.get.mockReturnValue(failing(LOST));
      expect(await failed(accounts.create(ME, NEW_ACCOUNT))).toEqual(
        new ChangeNotSentError(LOST),
      );
      expect(mas.post).not.toHaveBeenCalled();
    });

    it.each([
      ['conflict', 'taken'],
      ['refused', 'refused'],
    ] as const)('answers a %s with %s', async (failure, kind) => {
      const { accounts, answers, mas } = setup();
      answers.set('/users', failing(new ServerAdminError(failure)));

      expect(await finished(accounts.create(ME, NEW_ACCOUNT))).toEqual({
        kind,
      });
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it.each([
      ['no answer', LOST],
      ['a server error', PROXY_502],
      ['a refused access', new ServerAdminError('not-accepted')],
      ['a 403, which is about the admin', new ServerAdminError('refused', 403)],
      ['a 429, which is about the admin', new ServerAdminError('refused', 429)],
    ])('passes %s on', async (_name, error) => {
      const { accounts, answers, mas } = setup();
      answers.set('/users', failing(error));

      expect(await failed(accounts.create(ME, NEW_ACCOUNT))).toBe(error);
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it.each([
      ['refused', 'a weak password', new ServerAdminError('weak-password')],
      ['failed', 'another refusal', new ServerAdminError('refused')],
      ['failed', 'a 500 of the service', MAS_500],
      ['uncertain', "a proxy's error", PROXY_502],
      ['uncertain', 'a lost connection', LOST],
    ])(
      'has no password (%s) after %s, and still waits',
      async (password, _name, error) => {
        const { accounts, answers, requests } = setup();
        answers.set('/users/02ID/set-password', failing(error));
        requests.get
          .mockReturnValueOnce(of({ available: true }))
          .mockReturnValueOnce(failing(NOT_FOUND));
        const answer = finished(accounts.create(ME, NEW_ACCOUNT));
        expect(requests.get).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(1_000);

        expect(await answer).toEqual({
          kind: 'created-without-password',
          userId: LENA,
          password,
        });
      },
    );

    it('has no password when the answer does not name the account', async () => {
      const { accounts, answers, mas } = setup();
      answers.set('/users', of(null));

      expect(await finished(accounts.create(ME, NEW_ACCOUNT))).toEqual({
        kind: 'created-without-password',
        userId: LENA,
        password: 'failed',
      });
      expect(mas.post).toHaveBeenCalledOnce();
    });

    it('says that the password is missing although the homeserver never hears of the account', async () => {
      const { accounts, answers, requests } = setup();
      answers.set('/users/02ID/set-password', failing(LOST));
      requests.get
        .mockReturnValueOnce(of({ available: true }))
        .mockReturnValue(failing(NOT_FOUND));
      const answer = finished(accounts.create(ME, NEW_ACCOUNT));

      await vi.advanceTimersByTimeAsync(10_000);

      expect(await answer).toEqual({
        kind: 'created-without-password',
        userId: LENA,
        password: 'uncertain',
      });
    });

    it('is uncertain when the homeserver never hears of it', async () => {
      const { accounts, requests } = setup();
      requests.get
        .mockReturnValueOnce(of({ available: true }))
        .mockReturnValue(failing(NOT_FOUND));
      const failure = failed(accounts.create(ME, NEW_ACCOUNT));

      await vi.advanceTimersByTimeAsync(10_000);

      expect(await failure).toBeInstanceOf(ChangeNotConfirmedError);
    });
  });
});
