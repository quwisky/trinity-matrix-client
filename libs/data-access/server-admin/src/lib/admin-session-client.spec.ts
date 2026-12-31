import { HttpApiEvent, Method, type MatrixClient } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorizedRequest, createAdminSession } from './admin-session-client';
import {
  HOMESERVER,
  SIGN_IN_SERVICE,
  grantFor,
  neverAnswer,
  plain401,
  stubAdminNetwork,
  unknownToken,
  type Answer,
} from './admin-session.spec-harness';
import { ServerAdminError } from './server-admin-error';

const ME = '@me:hs';
const REVOCATION = `${SIGN_IN_SERVICE}oauth2/revoke`;

const settled = () => new Promise((done) => setTimeout(done));

const read = (client: MatrixClient) =>
  client.http.authedRequest(
    Method.Get,
    '/v2/users/%40me%3Ahs',
    undefined,
    undefined,
    {
      prefix: '/_synapse/admin',
    },
  );

const CONSOLE_METHODS = ['trace', 'debug', 'log', 'info', 'warn', 'error'];

describe('createAdminSession', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks the homeserver with the grant's token, and knows no user or device", async () => {
    const network = stubAdminNetwork();
    const { client } = createAdminSession(grantFor(ME));

    await read(client);

    expect(network.asked).toEqual([
      'GET /_synapse/admin/v2/users/%40me%3Ahs at-1',
    ]);
    expect(network.addresses).toEqual([
      `${HOMESERVER}/_synapse/admin/v2/users/%40me%3Ahs`,
    ]);
    expect(client.getUserId()).toBeNull();
    expect(client.getDeviceId()).toBeNull();
    expect(client.clientRunning).toBe(false);
  });

  it("finds the sign-in service below the token endpoint's own address", () => {
    expect(createAdminSession(grantFor(ME)).signInServiceUrl).toBe(
      SIGN_IN_SERVICE,
    );
    expect(
      createAdminSession(
        grantFor(ME, { tokenEndpoint: 'https://mas.example/oauth2/token' }),
      ).signInServiceUrl,
    ).toBe('https://mas.example/');
  });

  it('renews an expiring token before the first request, with the registered client', async () => {
    const network = stubAdminNetwork();
    const { client } = createAdminSession(
      grantFor(ME, { expiresAt: Date.now() + 100 }),
    );

    await read(client);

    expect(network.renewed).toEqual(['rt-1']);
    expect(network.asked).toEqual([
      'GET /_synapse/admin/v2/users/%40me%3Ahs at-2',
    ]);
    const [, renewal] = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith('/oauth2/token'))!;
    expect(String(renewal?.body)).toContain('client_id=trinity');
  });

  it('works without an expiry', async () => {
    const network = stubAdminNetwork();

    await read(
      createAdminSession(grantFor(ME, { expiresAt: undefined })).client,
    );

    expect(network.renewed).toEqual([]);
  });

  it.each([
    ['issuer', 'https://evil.example/'],
    ['token_endpoint', 'https://evil.example/oauth2/token'],
    ['revocation_endpoint', 'https://evil.example/oauth2/revoke'],
  ])(
    'does not renew when the homeserver names another %s, but still revokes at the granting service',
    async (field, address) => {
      const network = stubAdminNetwork();
      network.metadata = { ...network.metadata, [field]: address };
      const session = createAdminSession(grantFor(ME));

      expect(await session.client.http.refreshOAuthTokens()).toBe(false);
      expect(network.addresses).toEqual([
        `${HOMESERVER}/_matrix/client/v1/auth_metadata`,
      ]);
      network.addresses.length = 0;
      session.close();
      await settled();

      expect(network.addresses).toEqual([REVOCATION, REVOCATION]);
      expect([...network.revoked].sort()).toEqual(['at-1', 'rt-1']);
    },
  );

  it.each<[string, Answer]>([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed'))],
    ['answers 502', () => new Response('Bad gateway', { status: 502 })],
    ['never answers', neverAnswer],
  ])(
    'revokes with the registered client, asking the homeserver nothing, when it %s',
    async (_case, answer) => {
      const network = stubAdminNetwork(answer);
      network.metadataAnswer = answer;

      createAdminSession(grantFor(ME)).close();
      await settled();

      expect(network.addresses).toEqual([REVOCATION, REVOCATION]);
      expect([...network.revoked].sort()).toEqual(['at-1', 'rt-1']);
      for (const [, init] of vi.mocked(fetch).mock.calls) {
        expect(String(init?.body)).toContain('client_id=trinity');
      }
    },
  );

  it('revokes the access token of a grant without a refresh token', async () => {
    const network = stubAdminNetwork();

    createAdminSession(grantFor(ME, { refreshToken: undefined })).close();
    await settled();

    expect(network.revoked).toEqual(['at-1']);
  });

  it('gives up revoking after 30 s', async () => {
    vi.useFakeTimers();
    const network = stubAdminNetwork();
    network.revocation = 'stalled';
    createAdminSession(grantFor(ME)).close();
    const aborted = () =>
      vi.mocked(fetch).mock.calls.map(([, init]) => init?.signal?.aborted);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(aborted()).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);

    expect(aborted()).toEqual([true, true]);
  });

  it('follows no redirect with any request', async () => {
    const network = stubAdminNetwork();
    const session = createAdminSession(
      grantFor(ME, { expiresAt: Date.now() + 100 }),
    );

    await read(session.client);
    session.close();
    await settled();

    expect(network.addresses).toEqual([
      `${HOMESERVER}/_matrix/client/v1/auth_metadata`,
      `${SIGN_IN_SERVICE}oauth2/token`,
      `${HOMESERVER}/_synapse/admin/v2/users/%40me%3Ahs`,
      REVOCATION,
      REVOCATION,
    ]);
    for (const [, init] of vi.mocked(fetch).mock.calls) {
      expect(init?.redirect).toBe('error');
    }
  });

  it('renews without a revocation endpoint in the grant, and then revokes nowhere', async () => {
    const network = stubAdminNetwork();
    const session = createAdminSession(
      grantFor(ME, { revocationEndpoint: undefined }),
    );

    expect(await session.client.http.refreshOAuthTokens()).toBe(true);
    network.addresses.length = 0;
    session.close();
    await settled();

    expect(network.addresses).toEqual([]);
  });

  it('sends the request after 30 s when the metadata for renewing never comes', async () => {
    vi.useFakeTimers();
    const network = stubAdminNetwork();
    network.metadataAnswer = neverAnswer;
    const { client } = createAdminSession(
      grantFor(ME, { expiresAt: Date.now() + 100 }),
    );
    const answered = read(client);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(network.asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(network.asked).toHaveLength(1);
    await expect(answered).resolves.toEqual({});
  });

  it('writes no user ID or token to the console, whatever goes wrong', async () => {
    const logged = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method as 'log').mockImplementation(() => undefined),
    );
    const network = stubAdminNetwork(unknownToken);
    network.renewal = 'refused';
    const { client } = createAdminSession(
      grantFor(ME, { expiresAt: Date.now() + 100 }),
    );

    await read(client).catch(() => undefined);

    expect(network.renewed).not.toEqual([]);
    const text = JSON.stringify(logged.map(({ mock }) => mock.calls));
    expect(text).not.toMatch(/me%3Ahs|at-\d|rt-\d/);
  });
});

describe('authorizedRequest', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup(...answers: Answer[]) {
    const network = stubAdminNetwork(...answers);
    const session = createAdminSession(grantFor(ME));
    const signedOut = vi.fn();
    session.client.on(HttpApiEvent.SessionLoggedOut, signedOut);
    const request = (method: Method) =>
      firstValueFrom(
        authorizedRequest(session, method, () =>
          session.client.http.authedRequest(
            method,
            '/x',
            undefined,
            undefined,
            {
              prefix: '',
            },
          ),
        ),
      ).catch((error: unknown) => error);
    return { network, session, signedOut, request };
  }
  const NOT_ACCEPTED = new ServerAdminError('not-accepted');
  const accepted = () => Response.json({ ok: true });

  it('sends nothing until subscribed', () => {
    const { network, session } = setup();

    authorizedRequest(session, Method.Get, () => read(session.client));

    expect(network.addresses).toEqual([]);
  });

  it('renews after a 401 the SDK does not recognise, and repeats a read', async () => {
    const { network, request, signedOut } = setup(plain401, accepted);

    expect(await request(Method.Get)).toEqual({ ok: true });

    expect(network.asked).toEqual(['GET /x at-1', 'GET /x at-2']);
    expect(signedOut).not.toHaveBeenCalled();
  });

  it.each([Method.Post, Method.Put, Method.Delete])(
    'renews but never repeats a %s',
    async (method) => {
      const { network, request, signedOut } = setup(plain401, accepted);

      expect(await request(method)).toEqual(NOT_ACCEPTED);

      expect(network.asked).toEqual([`${method} /x at-1`]);
      expect(network.renewed).toEqual(['rt-1']);
      expect(signedOut).not.toHaveBeenCalled();
    },
  );

  it('reports the access as ended after a 401 with a renewed token', async () => {
    const { network, request, signedOut } = setup(plain401);

    expect(await request(Method.Get)).toEqual(NOT_ACCEPTED);

    expect(network.asked).toEqual(['GET /x at-1', 'GET /x at-2']);
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it.each([Method.Get, Method.Post])(
    'reports the access as ended when renewing for a %s is refused',
    async (method) => {
      const { network, request, signedOut } = setup(plain401);
      network.renewal = 'refused';

      expect(await request(method)).toEqual(NOT_ACCEPTED);

      expect(network.asked).toHaveLength(1);
      expect(signedOut).toHaveBeenCalledOnce();
    },
  );

  it.each(['down', 'unavailable', 'redirected'] as const)(
    'keeps the access when renewing finds the sign-in service %s',
    async (renewal) => {
      const { network, request, signedOut } = setup(plain401, accepted);
      network.renewal = renewal;

      expect(await request(Method.Get)).toHaveProperty('httpStatus', 401);
      expect(signedOut).not.toHaveBeenCalled();

      network.renewal = 'accepted';
      expect(await request(Method.Get)).toEqual({ ok: true });
    },
  );

  it('fails as not accepted when the SDK itself gave up', async () => {
    const { request, signedOut } = setup(unknownToken);

    expect(await request(Method.Get)).toEqual(NOT_ACCEPTED);
    expect(signedOut).toHaveBeenCalled();
  });

  it('renews once for requests that were refused together', async () => {
    let refuseSecond!: () => void;
    const secondAnswer = new Promise<void>((done) => (refuseSecond = done));
    const { network, request } = setup(
      plain401,
      () => secondAnswer.then(plain401),
      accepted,
    );

    const first = request(Method.Get);
    const second = request(Method.Get);
    expect(await first).toEqual({ ok: true });
    refuseSecond();

    expect(await second).toEqual({ ok: true });
    expect(network.renewed).toEqual(['rt-1']);
  });

  it('passes any other failure on', async () => {
    const { request, network } = setup(
      () => new Response('Bad gateway', { status: 502 }),
    );

    expect(await request(Method.Get)).toHaveProperty('httpStatus', 502);
    expect(network.renewed).toEqual([]);
  });
});
