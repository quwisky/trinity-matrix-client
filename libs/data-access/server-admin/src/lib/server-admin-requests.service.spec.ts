import { effect, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import { HTTPError, MatrixError, Method, timeoutSignal } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Observable, firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RESTORE } from './account-restore.port';
import {
  forbidden,
  grantFor,
  neverAnswer,
  plain401,
  stubAdminNetwork,
  type Answer,
} from './admin-session.spec-harness';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:hs';

function setup(authedRequest = vi.fn(async (): Promise<unknown> => ({}))) {
  const chatClient = { http: { authedRequest } };
  const checkStarted = vi.fn();
  const refresh = vi.fn(
    () =>
      new Observable<void>((subscriber) => {
        checkStarted();
        subscriber.next();
        subscriber.complete();
      }),
  );
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MatrixClientService, {
        accountIds: signal([ME]),
        clientFor: (id: string) => (id === ME ? chatClient : null) as never,
      }),
      MockProvider(ServerAdminAccessService, { refresh }),
      MockProvider(FeatureFlagsService, { serverAdmin: signal(true) }),
      { provide: ACCOUNT_RESTORE, useValue: {} },
    ],
  });
  return {
    requests: TestBed.inject(ServerAdminRequests),
    sessions: TestBed.inject(ServerAdminSessionsService),
    authedRequest,
    refresh,
    checkStarted,
  };
}

const failureOf = (request: Observable<unknown>) =>
  firstValueFrom(request).catch((error: unknown) => error);

describe('ServerAdminRequests', () => {
  it("reads through the named account's client once subscribed", async () => {
    const { requests, authedRequest } = setup(vi.fn(async () => ({ a: 1 })));

    const request = requests.get(ME, '/v1/x', { limit: 50 });
    expect(authedRequest).not.toHaveBeenCalled();

    expect(await firstValueFrom(request)).toEqual({ a: 1 });
    expect(authedRequest).toHaveBeenCalledExactlyOnceWith(
      Method.Get,
      '/v1/x',
      { limit: 50 },
      undefined,
      expect.anything(),
    );
  });

  it.each([
    ['PUT', Method.Put],
    ['POST', Method.Post],
    ['DELETE', Method.Delete],
  ] as const)('sends a %s with its body', async (name, method) => {
    const { requests, authedRequest } = setup();

    await firstValueFrom(requests.send(ME, name, '/v1/x', { on: true }));

    expect(authedRequest).toHaveBeenCalledExactlyOnceWith(
      method,
      '/v1/x',
      undefined,
      { on: true },
      expect.anything(),
    );
  });

  it('can abort a write only when told to', async () => {
    const { requests, authedRequest } = setup();
    const { signal: abortSignal } = new AbortController();
    const unlimited = {
      prefix: '/_synapse/admin',
      localTimeoutMs: 2_147_483_647,
    };

    await firstValueFrom(requests.send(ME, 'POST', '/v1/x'));
    await firstValueFrom(
      requests.send(ME, 'POST', '/v1/x', undefined, { abortSignal }),
    );

    expect(authedRequest.mock.calls.map((call: unknown[]) => call[4])).toEqual([
      unlimited,
      { ...unlimited, abortSignal },
    ]);
  });

  it.each([
    ['read', (requests: ServerAdminRequests) => requests.get(ME, '/v1/x')],
    [
      'write',
      (requests: ServerAdminRequests) => requests.send(ME, 'PUT', '/v1/x'),
    ],
  ])('checks the access again after a refused %s', async (_kind, request) => {
    const refused = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    const { requests, authedRequest, refresh, checkStarted } = setup(
      vi.fn().mockRejectedValue(refused),
    );

    expect(await failureOf(request(requests))).toBe(refused);

    expect(refresh).toHaveBeenCalledExactlyOnceWith(ME);
    expect(checkStarted).toHaveBeenCalledOnce();
    expect(authedRequest).toHaveBeenCalledOnce();
  });

  it('leaves the access alone after another failure', async () => {
    const broken = new HTTPError('x', 500);
    const { requests, refresh } = setup(vi.fn().mockRejectedValue(broken));

    expect(await failureOf(requests.get(ME, '/v1/x'))).toBe(broken);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('fails for an account that is not signed in', async () => {
    const { requests } = setup();

    const failure = await failureOf(requests.get('@gone:hs', '/v1/x'));

    expect(failure).toBeInstanceOf(ServerAdminError);
    expect(failure).toHaveProperty('failure', 'not-signed-in');
  });

  describe('with a separate admin access', () => {
    afterEach(() => vi.unstubAllGlobals());

    const setupAdmin = (...answers: Answer[]) => {
      const network = stubAdminNetwork(...answers);
      const parts = setup();
      parts.sessions.begin(grantFor(ME));
      return { ...parts, network };
    };
    const NOT_ACCEPTED = new ServerAdminError('not-accepted');

    it('sends the request with that access only', async () => {
      const { requests, network, authedRequest } = setupAdmin();

      await firstValueFrom(requests.send(ME, 'PUT', '/v1/x', { on: true }));

      expect(network.asked).toEqual(['PUT /_synapse/admin/v1/x at-1']);
      expect(authedRequest).not.toHaveBeenCalled();
    });

    it('repeats a read once with a renewed token', async () => {
      const { requests, network } = setupAdmin(plain401, () =>
        Response.json({ a: 1 }),
      );

      expect(await firstValueFrom(requests.get(ME, '/v1/x'))).toEqual({ a: 1 });

      expect(network.asked).toEqual([
        'GET /_synapse/admin/v1/x at-1',
        'GET /_synapse/admin/v1/x at-2',
      ]);
    });

    it('never repeats a write, and keeps the renewed access', async () => {
      const { requests, network, sessions } = setupAdmin(plain401);

      expect(await failureOf(requests.send(ME, 'POST', '/v1/x'))).toEqual(
        NOT_ACCEPTED,
      );

      expect(network.asked).toEqual(['POST /_synapse/admin/v1/x at-1']);
      expect(sessions.sessionOf(ME)).not.toBeNull();
    });

    it('ends the access when a renewed token is refused too', async () => {
      const { requests, sessions } = setupAdmin(plain401);

      expect(await failureOf(requests.get(ME, '/v1/x'))).toEqual(NOT_ACCEPTED);

      expect(sessions.sessionOf(ME)).toBeNull();
      expect(sessions.endedByServer()).toEqual(new Set([ME]));
    });

    it('sends no write whose signal ran out while the token was renewed', async () => {
      vi.useFakeTimers();
      const network = stubAdminNetwork();
      let renew!: () => void;
      network.renewalHeld = new Promise((done) => (renew = done));
      const { requests, sessions } = setup();
      sessions.begin(grantFor(ME, { expiresAt: Date.now() + 100 }));
      const failure = failureOf(
        requests.send(ME, 'POST', '/v1/x', undefined, {
          abortSignal: timeoutSignal(30_000),
        }),
      );

      await vi.advanceTimersByTimeAsync(30_000);
      renew();

      expect(await failure).toHaveProperty('name', 'AbortError');
      expect(network.renewed).toEqual(['rt-1']);
      expect(network.asked).toEqual([]);
      vi.useRealTimers();
    });

    it('never gives up on a slow write', async () => {
      vi.useFakeTimers();
      const { requests } = setupAdmin(neverAnswer);
      const failed = vi.fn();
      requests.send(ME, 'POST', '/v1/x').subscribe({ error: failed });

      await vi.advanceTimersByTimeAsync(3_600_000);

      expect(failed).not.toHaveBeenCalled();
      vi.useRealTimers();
    });

    it('checks the access again after a 403', async () => {
      const { requests, refresh } = setupAdmin(forbidden);

      await failureOf(requests.get(ME, '/v1/x'));

      expect(refresh).toHaveBeenCalledExactlyOnceWith(ME);
    });

    it('checks nothing after a 403 for an access that has ended since', async () => {
      let answer!: (response: Response) => void;
      const { requests, sessions, refresh } = setupAdmin(
        () => new Promise((resolve) => (answer = resolve)),
      );
      const failure = failureOf(requests.get(ME, '/v1/x'));
      await vi.waitFor(() => expect(answer).toBeDefined());

      sessions.end(ME);
      answer(forbidden());

      expect(await failure).toHaveProperty('errcode', 'M_FORBIDDEN');
      expect(refresh).not.toHaveBeenCalled();
    });

    it('keeps the access when it could not be renewed for lack of a connection', async () => {
      const { requests, sessions, network } = setupAdmin(plain401);
      network.renewal = 'down';

      expect(await failureOf(requests.get(ME, '/v1/x'))).toHaveProperty(
        'httpStatus',
        401,
      );
      expect(sessions.sessionOf(ME)).not.toBeNull();
    });
  });

  it('passes a 401 of the chat client on without repeating anything', async () => {
    const refused = new HTTPError('x', 401);
    const { requests, authedRequest } = setup(
      vi.fn().mockRejectedValue(refused),
    );

    expect(await failureOf(requests.get(ME, '/v1/x'))).toBe(refused);
    expect(authedRequest).toHaveBeenCalledOnce();
  });

  it('gives an effect that sends a request no reason to run again', async () => {
    const network = stubAdminNetwork();
    const { requests, sessions, authedRequest } = setup();
    TestBed.runInInjectionContext(() =>
      effect(() => void requests.get(ME, '/v1/x').subscribe()),
    );
    TestBed.tick();

    sessions.begin(grantFor(ME));
    TestBed.tick();

    expect(authedRequest).toHaveBeenCalledOnce();
    expect(network.asked).toEqual([]);
    vi.unstubAllGlobals();
  });
});
