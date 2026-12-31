import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import type { AdminGrant } from '@trinity/util/matrix';
import { ConnectionError, HTTPError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Observable, firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RESTORE } from './account-restore.port';
import {
  grantFor,
  neverAnswer,
  plain401,
  stubAdminNetwork,
  type Answer,
} from './admin-session.spec-harness';
import {
  MasAdminRequests,
  NoMasInterfaceError,
} from './mas-admin-requests.service';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:one.example';
const TITLE = 'About alice, from the server';

const masError =
  (status: number, title = TITLE): Answer =>
  () =>
    Response.json({ errors: [{ title }] }, { status });

const setup = (...answers: Answer[]) => setupWith(grantFor(ME), ...answers);

function setupWith(grant: AdminGrant, ...answers: Answer[]) {
  const network = stubAdminNetwork(...answers);
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MatrixClientService, {
        accountIds: signal([ME]),
        clientFor: () => ({}) as never,
      }),
      MockProvider(FeatureFlagsService, { serverAdmin: signal(true) }),
      { provide: ACCOUNT_RESTORE, useValue: {} },
    ],
  });
  const sessions = TestBed.inject(ServerAdminSessionsService);
  sessions.begin(grant);
  return { network, sessions, requests: TestBed.inject(MasAdminRequests) };
}

const failureOf = (request: Observable<unknown>) =>
  firstValueFrom(request).catch((error: unknown) => error);

describe('MasAdminRequests', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ['https://auth.one.example/', 'https://auth.one.example'],
    ['https://auth.one.example/auth/', 'https://auth.one.example/auth'],
  ])('asks the admin interface of the service at %s', async (at, base) => {
    const { network, requests } = setupWith(
      grantFor(ME, { tokenEndpoint: `${at}oauth2/token` }),
      () => Response.json({ data: [] }),
    );

    const request = requests.get(ME, '/users', { 'page[first]': 100 });
    expect(network.addresses).toEqual([]);

    expect(await firstValueFrom(request)).toEqual({ data: [] });
    expect(network.addresses).toEqual([`${base}/api/admin/v1/users`]);
    const [url] = vi.mocked(fetch).mock.lastCall ?? [];
    expect((url as URL).searchParams.get('page[first]')).toBe('100');
  });

  it('reads how the service describes its interface', async () => {
    const description = { paths: { '/api/admin/v1/users': {} } };
    const { network, requests } = setup(() => Response.json(description));

    expect(await firstValueFrom(requests.apiDescription(ME))).toEqual(
      description,
    );
    expect(network.asked).toEqual(['GET /auth/api/spec.json at-1']);
  });

  it('sends a change with its body and the admin token', async () => {
    const { network, requests } = setup(() => Response.json({ data: {} }));

    await firstValueFrom(
      requests.post(ME, '/users/1/deactivate', { skip_erase: true }),
    );

    expect(network.asked).toEqual([
      'POST /auth/api/admin/v1/users/1/deactivate at-1',
    ]);
    const [, init] = vi.mocked(fetch).mock.lastCall ?? [];
    expect(init?.body).toBe('{"skip_erase":true}');
    expect(new Headers(init?.headers).get('content-type')).toBe(
      'application/json',
    );
  });

  it('takes an empty answer to a change for success', async () => {
    const { requests } = setup(() => new Response(null, { status: 204 }));

    expect(
      await firstValueFrom(requests.post(ME, '/users/1/set-password', {})),
    ).toBeUndefined();
  });

  it('asks nothing without an admin access', async () => {
    const { network, sessions, requests } = setup();
    sessions.end(ME);

    expect(await failureOf(requests.get(ME, '/users'))).toEqual(
      new ServerAdminError('not-signed-in'),
    );
    expect(network.asked).toEqual([]);
  });

  it.each([
    [404, TITLE, 'not-found', undefined],
    [409, TITLE, 'conflict', undefined],
    [400, 'Password is too weak', 'weak-password', undefined],
    [400, TITLE, 'refused', 400],
    [403, TITLE, 'refused', 403],
    [429, TITLE, 'refused', 429],
  ] as const)(
    'types a %i titled "%s" as %s',
    async (status, title, failure, httpStatus) => {
      const { requests } = setup(masError(status, title));

      const error = await failureOf(requests.post(ME, '/users'));

      expect(error).toEqual(new ServerAdminError(failure, httpStatus));
      expect(error).toHaveProperty('failure', failure);
    },
  );

  it.each([
    ['a web page', () => new Response('<h1>No</h1>', { status: 404 })],
    [
      'JSON of something else',
      () => Response.json({ detail: 'No' }, { status: 404 }),
    ],
  ])('does not take a 404 with %s for a missing thing', async (_, answer) => {
    const { requests } = setup(answer);

    const error = await failureOf(requests.get(ME, '/users/1'));

    expect(error).toBeInstanceOf(NoMasInterfaceError);
    expect(error).toHaveProperty('failure', 'unsupported');
  });

  it.each([
    ['a server error', masError(500), HTTPError],
    // Not the sign-in service's own words, so it may have done it.
    ["a proxy's refusal", () => new Response('', { status: 403 }), HTTPError],
    [
      'a lost connection',
      () => Promise.reject(new TypeError('Failed to fetch')),
      ConnectionError,
    ],
  ])('leaves %s as it is', async (_name, answer, type) => {
    const { requests } = setup(answer);

    expect(await failureOf(requests.post(ME, '/users'))).toBeInstanceOf(type);
  });

  it.each([400, 404, 409, 500])(
    "keeps the server's own text of a %i out of messages and logs",
    async (status) => {
      const logged = (['debug', 'log', 'info', 'warn', 'error'] as const).map(
        (method) =>
          vi.spyOn(console, method).mockImplementation(() => undefined),
      );
      const { requests } = setup(masError(status));

      const error = (await failureOf(requests.get(ME, '/users'))) as Error;

      expect(error).toBeInstanceOf(Error);
      expect(`${error.message} ${error.stack}`).not.toContain(TITLE);
      logged.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    },
  );

  it('repeats a read once with a renewed token', async () => {
    const { network, requests } = setup(plain401, () =>
      Response.json({ data: 1 }),
    );

    expect(await firstValueFrom(requests.get(ME, '/users'))).toEqual({
      data: 1,
    });
    expect(network.asked).toEqual([
      'GET /auth/api/admin/v1/users at-1',
      'GET /auth/api/admin/v1/users at-2',
    ]);
  });

  it('never repeats a change, and keeps the renewed access', async () => {
    const { network, sessions, requests } = setup(plain401);

    expect(await failureOf(requests.post(ME, '/users'))).toHaveProperty(
      'failure',
      'not-accepted',
    );
    expect(network.asked).toHaveLength(1);
    expect(sessions.sessionOf(ME)).not.toBeNull();
  });

  it('knows that nothing was done when a refused token could not be renewed', async () => {
    const { network, sessions, requests } = setup(plain401);
    network.renewal = 'down';

    expect(await failureOf(requests.post(ME, '/users'))).toHaveProperty(
      'failure',
      'not-accepted',
    );
    expect(sessions.sessionOf(ME)).not.toBeNull();
  });

  it('ends the access when a renewed token is refused too', async () => {
    const { sessions, requests } = setup(plain401);

    expect(await failureOf(requests.get(ME, '/users'))).toHaveProperty(
      'failure',
      'not-accepted',
    );
    expect(sessions.sessionOf(ME)).toBeNull();
  });

  it('gives up on a read after 30 s, and never on a change', async () => {
    vi.useFakeTimers();
    const { requests } = setup(neverAnswer);
    const [readFailed, changeFailed] = [vi.fn(), vi.fn()];
    requests.get(ME, '/users').subscribe({ error: readFailed });
    requests.post(ME, '/users').subscribe({ error: changeFailed });

    await vi.advanceTimersByTimeAsync(29_000);
    expect(readFailed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(readFailed).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(changeFailed).not.toHaveBeenCalled();
  });
});
