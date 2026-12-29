import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { HTTPError, MatrixError, Method } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Observable, firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';

const ME = '@me:hs';

function setup(authedRequest = vi.fn(async (): Promise<unknown> => ({}))) {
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
        clientFor: (id: string) =>
          (id === ME ? { http: { authedRequest } } : null) as never,
      }),
      MockProvider(ServerAdminAccessService, { refresh }),
    ],
  });
  return {
    requests: TestBed.inject(ServerAdminRequests),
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
});
