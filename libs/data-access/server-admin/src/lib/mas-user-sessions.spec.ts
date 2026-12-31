import { TestBed } from '@angular/core/testing';
import { ConnectionError } from 'matrix-js-sdk';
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
import { MasAdminRequests } from './mas-admin-requests.service';
import { MasUserSessions } from './mas-user-sessions';
import { MasUsers, type MasUser } from './mas-users';
import { ServerAdminError } from './server-admin-error';

const ME = '@me:hs';
const DEALS = '@deals:hs';
const MAS_ID = '01USER';
const FOUND: MasUser = {
  id: MAS_ID,
  admin: false,
  locked: false,
  deactivated: false,
};
const LOST = new ConnectionError('https://hs/01SESSION?device=PHONE');
const ALREADY_FINISHED = new ServerAdminError('refused', 400);
const ADMIN = '/api/admin/v1';

const compat = (id: string, device_id: unknown) => ({
  id,
  attributes: { device_id },
});
const oauth = (id: string, scope: unknown) => ({ id, attributes: { scope } });
const STABLE = 'urn:matrix:client:device:';
const UNSTABLE = 'urn:matrix:org.matrix.msc2967.client:device:';

function setup() {
  /** Every request, in the order sent. */
  const sent: string[] = [];
  const pages = new Map<string, unknown>();
  const failures = new Map<string, Observable<unknown>>();
  const get = vi.fn(
    (_accountId: string, path: string, _query: object): Observable<unknown> =>
      defer(() => {
        sent.push(`GET ${path}`);
        return failures.get(path) ?? of({ data: pages.get(path) ?? [] });
      }),
  );
  const post = vi.fn((_accountId: string, path: string): Observable<unknown> =>
    defer(() => {
      sent.push(path);
      return failures.get(path) ?? of({});
    }),
  );
  const apiDescription = vi.fn((_accountId: string): Observable<unknown> =>
    defer(() => {
      sent.push('GET description');
      return of({
        paths: {
          [`${ADMIN}/compat-sessions`]: {},
          [`${ADMIN}/personal-sessions`]: {},
        },
      });
    }),
  );
  const find = vi.fn((): Observable<MasUser | null> => of(FOUND));
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MasAdminRequests, { get, post, apiDescription } as never),
      MockProvider(MasUsers, { find }),
    ],
  });
  return {
    sessions: TestBed.inject(MasUserSessions),
    sent,
    pages,
    failures,
    get,
    post,
    apiDescription,
    find,
    finished: () => sent.filter((path) => /\/(finish|revoke)$/.test(path)),
  };
}

describe('MasUserSessions', () => {
  const logged = vi.fn((..._data: unknown[]) => undefined);

  beforeEach(() => {
    logged.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(logged);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('ending all of them', () => {
    it('ends those of browsers first, as one could sign a new app in', async () => {
      const { sessions, sent, pages, get } = setup();
      pages.set('/user-sessions', [{ id: 'U/1', attributes: {} }]);
      pages.set('/compat-sessions', [
        compat('C1', 'PHONE'),
        compat('C2', null),
      ]);
      pages.set('/oauth2-sessions', [oauth('O1', 'openid')]);
      pages.set('/personal-sessions', [
        oauth('P1', `${STABLE}BOT`),
        oauth('P2', 'urn:matrix:client:api:*'),
      ]);

      expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('ended');

      expect(sent).toEqual([
        'GET /user-sessions',
        '/user-sessions/U%2F1/finish',
        'GET /compat-sessions',
        '/compat-sessions/C1/finish',
        '/compat-sessions/C2/finish',
        'GET /oauth2-sessions',
        '/oauth2-sessions/O1/finish',
        'GET /personal-sessions',
        '/personal-sessions/P1/revoke',
        '/personal-sessions/P2/revoke',
      ]);
      expect(get).toHaveBeenCalledWith(ME, '/user-sessions', {
        'filter[user]': MAS_ID,
        'filter[status]': 'active',
        'page[first]': 100,
      });
    });

    it('takes the personal sessions that act as the person, not those they own', async () => {
      const { sessions, get } = setup();

      await firstValueFrom(sessions.endAll(ME, MAS_ID));

      expect(get).toHaveBeenLastCalledWith(ME, '/personal-sessions', {
        'filter[actor_user]': MAS_ID,
        'filter[status]': 'active',
        'page[first]': 100,
      });
    });

    it.each([
      new ServerAdminError('conflict'),
      new ServerAdminError('not-found'),
    ])(
      'counts a personal session as ended that is over already: %s',
      async (error) => {
        const { sessions, pages, failures } = setup();
        pages.set('/personal-sessions', [oauth('P1', `${STABLE}BOT`)]);
        failures.set(
          '/personal-sessions/P1/revoke',
          throwError(() => error),
        );

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('ended');
      },
    );

    describe('when the personal sessions cannot be read', () => {
      const unread = (description?: Observable<unknown>) => {
        const made = setup();
        // A browser can't tell a missing address from a lost connection there.
        made.failures.set(
          '/personal-sessions',
          throwError(() => LOST),
        );
        if (description) made.apiDescription.mockReturnValue(description);
        return made;
      };
      const older = of({ paths: { [`${ADMIN}/compat-sessions`]: {} } });

      it('has none to end when the service describes itself without them', async () => {
        const { sessions, apiDescription } = unread(older);

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('ended');
        expect(apiDescription).toHaveBeenCalledExactlyOnceWith(ME);
        expect(logged).not.toHaveBeenCalled();
      });

      it('still says so when another list failed', async () => {
        const { sessions, failures } = unread(older);
        failures.set(
          '/compat-sessions',
          throwError(() => LOST),
        );

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe(
          'failed',
        );
      });

      it.each([
        ['lists them', undefined],
        ['cannot be read', throwError(() => LOST)],
        ['is empty', of(undefined)],
        ['is of something else', of({ paths: { '/pets': {} } })],
        ['has no paths', of({ paths: null })],
      ])('fails when the description %s', async (_, description) => {
        const { sessions } = unread(description);

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe(
          'failed',
        );
        expect(logged).toHaveBeenCalledOnce();
      });
    });

    it('does not ask for the description when one could not be ended', async () => {
      const { sessions, pages, failures, apiDescription } = setup();
      pages.set('/personal-sessions', [oauth('P1', `${STABLE}BOT`)]);
      failures.set(
        '/personal-sessions/P1/revoke',
        throwError(() => LOST),
      );

      expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('failed');
      expect(apiDescription).not.toHaveBeenCalled();
    });

    it.each([ALREADY_FINISHED, new ServerAdminError('not-found')])(
      'counts a session as ended that is over already: %s',
      async (error) => {
        const { sessions, pages, failures } = setup();
        pages.set('/compat-sessions', [compat('C1', 'PHONE')]);
        failures.set(
          '/compat-sessions/C1/finish',
          throwError(() => error),
        );

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('ended');
        expect(logged).not.toHaveBeenCalled();
      },
    );

    it.each([LOST, new ServerAdminError('refused', 403)])(
      'goes on after one that failed, sends it once, and says so: %s',
      async (error) => {
        const { sessions, pages, failures, finished } = setup();
        pages.set('/user-sessions', [{ id: 'U1', attributes: {} }]);
        pages.set('/compat-sessions', [
          compat('C1', 'PHONE'),
          compat('C2', 'TABLET'),
        ]);
        failures.set(
          '/user-sessions/U1/finish',
          throwError(() => error),
        );

        expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe(
          'failed',
        );
        expect(finished()).toEqual([
          '/user-sessions/U1/finish',
          '/compat-sessions/C1/finish',
          '/compat-sessions/C2/finish',
        ]);
      },
    );

    it('goes on with the others when one list cannot be read', async () => {
      const { sessions, pages, failures, finished } = setup();
      failures.set(
        '/user-sessions',
        throwError(() => LOST),
      );
      pages.set('/oauth2-sessions', [oauth('O1', 'openid')]);

      expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('failed');
      expect(finished()).toEqual(['/oauth2-sessions/O1/finish']);
    });

    it('ends nothing of a list with something else in it', async () => {
      const { sessions, pages, finished } = setup();
      pages.set('/compat-sessions', [compat('C1', 'PHONE'), {}]);

      expect(await firstValueFrom(sessions.endAll(ME, MAS_ID))).toBe('failed');
      expect(finished()).toEqual([]);
    });

    it('ends five at once', () => {
      const { sessions, pages, failures, finished } = setup();
      const ids = ['1', '2', '3', '4', '5', '6', '7'];
      pages.set(
        '/compat-sessions',
        ids.map((id) => compat(id, id)),
      );
      const first$ = new Subject<unknown>();
      for (const id of ids) {
        failures.set(
          `/compat-sessions/${id}/finish`,
          id === '1' ? first$ : NEVER,
        );
      }

      const ending = sessions.endAll(ME, MAS_ID).subscribe();

      expect(finished()).toHaveLength(5);
      first$.complete();
      expect(finished()).toHaveLength(6);
      ending.unsubscribe();
    });

    it('gives up after 20 s', () => {
      vi.useFakeTimers();
      const { sessions, failures } = setup();
      failures.set('/user-sessions', NEVER);
      const answered = vi.fn();
      sessions.endAll(ME, MAS_ID).subscribe(answered);

      vi.advanceTimersByTime(19_999);
      expect(answered).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(answered).toHaveBeenCalledExactlyOnceWith('failed');
    });

    it('logs one line about any number of failures, without an ID', async () => {
      const { sessions, pages, failures } = setup();
      pages.set('/compat-sessions', [
        compat('C1', 'PHONE'),
        compat('C2', 'TABLET'),
      ]);
      for (const id of ['C1', 'C2']) {
        failures.set(
          `/compat-sessions/${id}/finish`,
          throwError(() => LOST),
        );
      }

      await firstValueFrom(sessions.endAll(ME, MAS_ID));

      expect(logged).toHaveBeenCalledOnce();
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(
        /C1|C2|PHONE|TABLET|01|@|hs/,
      );
    });
  });

  describe('ending those of some devices', () => {
    const end = (sessions: MasUserSessions, ...deviceIds: string[]) =>
      firstValueFrom(sessions.endDevices(ME, DEALS, deviceIds));

    it('leaves those of other devices, of none and of browsers', async () => {
      const { sessions, pages, sent, find } = setup();
      pages.set('/compat-sessions', [
        compat('C1', 'PHONE'),
        compat('C2', 'PHONE2'),
        compat('C3', null),
      ]);
      pages.set('/oauth2-sessions', [
        oauth('O1', `openid ${STABLE}PHONE`),
        oauth('O2', `${UNSTABLE}TABLET urn:matrix:client:api:*`),
        oauth('O3', `${STABLE}TABLET ${UNSTABLE}TABLET`),
        oauth('O4', `${STABLE}PHONE2`),
        oauth('O5', 'urn:mas:admin'),
        oauth('O6', `${STABLE}PHONE ${STABLE}LAPTOP`),
      ]);
      pages.set('/personal-sessions', [
        oauth('P1', `${STABLE}TABLET`),
        oauth('P2', `${STABLE}BOT`),
        oauth('P3', 'urn:matrix:client:api:*'),
      ]);

      expect(await end(sessions, 'PHONE', 'TABLET')).toBe('ended');

      expect(find).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(sent).toEqual([
        'GET /compat-sessions',
        '/compat-sessions/C1/finish',
        'GET /oauth2-sessions',
        '/oauth2-sessions/O1/finish',
        '/oauth2-sessions/O2/finish',
        '/oauth2-sessions/O3/finish',
        'GET /personal-sessions',
        '/personal-sessions/P1/revoke',
      ]);
    });

    it.each([
      ['/compat-sessions', compat('C1', 5)],
      ['/oauth2-sessions', oauth('O1', undefined)],
      ['/personal-sessions', oauth('P1', undefined)],
    ])('fails when %s does not say which device', async (path, session) => {
      const { sessions, pages, finished } = setup();
      pages.set(path, [session]);

      expect(await end(sessions, 'PHONE')).toBe('failed');
      expect(finished()).toEqual([]);
    });

    it('has nothing to end for an account the service does not know', async () => {
      const { sessions, sent, find } = setup();
      find.mockReturnValue(of(null));

      expect(await end(sessions, 'PHONE')).toBe('unknown-account');
      expect(sent).toEqual([]);
    });

    it('fails when the service cannot say whose they are', async () => {
      const { sessions, sent, find } = setup();
      find.mockReturnValue(throwError(() => LOST));

      expect(await end(sessions, 'PHONE')).toBe('failed');
      expect(sent).toEqual([]);
    });
  });
});
