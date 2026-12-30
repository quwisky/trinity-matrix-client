import {
  ConnectionError,
  HTTPError,
  MatrixError,
  Method,
  type MatrixClient,
} from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { adminRequest } from './admin-request';
import { ServerAdminError } from './server-admin-error';

const ADMIN_PREFIX = '/_synapse/admin';

function fakeClient(authedRequest = vi.fn(async (): Promise<unknown> => ({}))) {
  return {
    authedRequest,
    client: { http: { authedRequest } } as unknown as MatrixClient,
  };
}

const failureOf = (error: unknown) => {
  const { client } = fakeClient(vi.fn().mockRejectedValue(error));
  return firstValueFrom(adminRequest(client, Method.Get, '/x')).catch(
    (e: unknown) => e,
  );
};

describe('adminRequest', () => {
  it('sends nothing until subscribed, then answers with the body', async () => {
    const { client, authedRequest } = fakeClient(
      vi.fn(async () => ({ total: 3 })),
    );

    const request = adminRequest(client, Method.Get, '/v2/users', { from: 50 });
    expect(authedRequest).not.toHaveBeenCalled();

    expect(await firstValueFrom(request)).toEqual({ total: 3 });
    expect(authedRequest).toHaveBeenCalledExactlyOnceWith(
      Method.Get,
      '/v2/users',
      { from: 50 },
      undefined,
      { prefix: ADMIN_PREFIX, localTimeoutMs: 30_000 },
    );
  });

  it("lifts the client's own time limit from a write", async () => {
    const { client, authedRequest } = fakeClient();

    await firstValueFrom(
      adminRequest(client, Method.Post, '/v1/deactivate/x', undefined, {
        erase: false,
      }),
    );

    // The longest delay a timer takes; a longer one, Infinity included, fires at once.
    expect(authedRequest).toHaveBeenCalledExactlyOnceWith(
      Method.Post,
      '/v1/deactivate/x',
      undefined,
      { erase: false },
      { prefix: ADMIN_PREFIX, localTimeoutMs: 2_147_483_647 },
    );
  });

  it.each([
    [
      '404 M_NOT_FOUND',
      new MatrixError({ errcode: 'M_NOT_FOUND' }, 404),
      'not-found',
    ],
    [
      '400 M_UNRECOGNIZED',
      new MatrixError({ errcode: 'M_UNRECOGNIZED' }, 400),
      'unsupported',
    ],
    ['404 without a Matrix body', new HTTPError('x', 404), 'unsupported'],
    ['405', new HTTPError('x', 405), 'unsupported'],
  ])('types %s', async (_answer, error, failure) => {
    const thrown = await failureOf(error);

    expect(thrown).toBeInstanceOf(ServerAdminError);
    expect((thrown as ServerAdminError).failure).toBe(failure);
  });

  it.each([
    ['403', new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)],
    ['429', new MatrixError({ errcode: 'M_LIMIT_EXCEEDED' }, 429)],
    ['no connection', new ConnectionError('x')],
  ])('passes %s through unchanged', async (_answer, error) => {
    expect(await failureOf(error)).toBe(error);
  });
});
