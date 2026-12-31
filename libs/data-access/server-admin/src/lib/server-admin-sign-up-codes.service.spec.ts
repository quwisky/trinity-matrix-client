import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ClientPrefix,
  ConnectionError,
  HTTPError,
  MatrixError,
  Method,
} from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { Observable, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { READ_TIMEOUT_MS } from './admin-request';
import { HomeserverCodes } from './homeserver-codes';
import { MasCodes } from './mas-codes';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { ServerAdminSignUpCodesService } from './server-admin-sign-up-codes.service';

const ME = '@me:hs';
const OTHER = '@other:hs';
const RAW = {
  token: 'abc',
  uses_allowed: 3,
  pending: 1,
  completed: 2,
  expiry_time: 1_800_000_000_000,
};
const CODE = {
  id: 'abc',
  revoked: false,
  code: 'abc',
  accountsAllowed: 3,
  accountsCreated: 2,
  endsAt: 1_800_000_000_000,
};

const UNLIMITED = {
  id: 'aaa',
  revoked: false,
  code: 'aaa',
  accountsAllowed: null,
  accountsCreated: 0,
  endsAt: null,
};

function setup({
  read = {} as unknown,
  sent = {} as unknown,
  register = async (): Promise<unknown> => ({}),
} = {}) {
  const get = vi.fn((..._request: unknown[]): Observable<unknown> => of(read));
  const send = vi.fn((..._request: unknown[]): Observable<unknown> => of(sent));
  const request = vi.fn(register);
  const authedRequest = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      MockProvider(ServerAdminRequests, { get, send } as never),
      MockProvider(ServerAdminSessionsService, { sessionOf: () => null }),
      MockProvider(MatrixClientService, {
        clientFor: (id: string) =>
          (id === ME ? { http: { request, authedRequest } } : null) as never,
      }),
    ],
  });
  return {
    codes: TestBed.inject(ServerAdminSignUpCodesService),
    get,
    send,
    request,
    authedRequest,
  };
}

const fakeCodes = () => ({
  codes: vi.fn(() => of([])),
  create: vi.fn(() => of(CODE)),
  retire: vi.fn(() => of(undefined)),
  signUpMode: vi.fn(() => of(null)),
});

const failing = (error: unknown) => throwError(() => error);
const refusal = (status: number, body: object) =>
  new MatrixError(body as never, status);

describe('ServerAdminSignUpCodesService', () => {
  afterEach(() => void vi.useRealTimers());

  it("lists the codes in the server's order", async () => {
    const { codes, get } = setup({
      read: {
        registration_tokens: [
          RAW,
          {
            token: 'aaa',
            uses_allowed: null,
            pending: 0,
            completed: 0,
            expiry_time: null,
          },
        ],
      },
    });

    expect(await firstValueFrom(codes.codes(ME))).toEqual([CODE, UNLIMITED]);
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/registration_tokens');
  });

  it('takes a limit or an end the server leaves out as none', async () => {
    const { codes } = setup({
      read: { registration_tokens: [{ token: 'aaa', completed: 0 }] },
    });

    expect(await firstValueFrom(codes.codes(ME))).toEqual([UNLIMITED]);
  });

  it.each([{}, { registration_tokens: null }, { registration_tokens: {} }])(
    'does not take %o as a list of codes',
    async (read) => {
      const { codes } = setup({ read });

      await expect(firstValueFrom(codes.codes(ME))).rejects.toEqual(
        new ServerAdminError('unsupported'),
      );
    },
  );

  it('makes a code with limits, counting the days from subscription', async () => {
    vi.useFakeTimers({ now: 1_000 });
    const { codes, send } = setup({ sent: RAW });

    const made = codes.create(ME, { accounts: 1, days: 7 });
    vi.setSystemTime(5_000);

    expect(await firstValueFrom(made)).toEqual(CODE);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'POST',
      '/v1/registration_tokens/new',
      { uses_allowed: 1, expiry_time: 5_000 + 604_800_000 },
    );
  });

  it('leaves out the limits that are not set', async () => {
    const { codes, send } = setup({ sent: RAW });

    await firstValueFrom(codes.create(ME, { accounts: null, days: null }));

    expect(send.mock.calls[0][3]).toStrictEqual({});
  });

  it('deletes a code, encoded in the path', async () => {
    const { codes, send } = setup();

    await firstValueFrom(codes.retire(ME, 'a/b'));

    expect(send).toHaveBeenCalledExactlyOnceWith(
      ME,
      'DELETE',
      '/v1/registration_tokens/a%2Fb',
    );
  });

  it('counts a code that is already gone as deleted', async () => {
    const { codes, send } = setup();
    send.mockReturnValue(failing(new ServerAdminError('not-found')));

    await expect(
      firstValueFrom(codes.retire(ME, 'abc')),
    ).resolves.toBeUndefined();
  });

  it.each([
    new ServerAdminError('unsupported'),
    new HTTPError('forbidden', 403),
  ])('does not hide that deleting failed with %s', async (error) => {
    const { codes, send } = setup();
    send.mockReturnValue(failing(error));

    await expect(firstValueFrom(codes.retire(ME, 'abc'))).rejects.toBe(error);
  });

  describe('what signing up asks for', () => {
    const flows = (...stages: string[][]) => ({
      flows: stages.map((stages) => ({ stages })),
    });
    const answering = (error: unknown) =>
      setup({ register: () => Promise.reject(error) });

    it('asks without the access token', async () => {
      const { codes, request, authedRequest } = setup();

      const mode = codes.signUpMode(ME);
      expect(request).not.toHaveBeenCalled();
      await firstValueFrom(mode);

      expect(request).toHaveBeenCalledExactlyOnceWith(
        Method.Post,
        '/register',
        undefined,
        {},
        { prefix: ClientPrefix.V3, localTimeoutMs: READ_TIMEOUT_MS },
      );
      expect(authedRequest).not.toHaveBeenCalled();
    });

    it.each([
      'm.login.registration_token',
      'org.matrix.msc3231.login.registration_token',
    ])('is a code when any flow has %s', async (stage) => {
      const { codes } = answering(
        refusal(401, flows(['m.login.dummy'], ['m.login.terms', stage])),
      );

      expect(await firstValueFrom(codes.signUpMode(ME))).toBe('code');
    });

    it('is open when no flow asks for a code', async () => {
      const { codes } = answering(refusal(401, flows(['m.login.dummy'])));

      expect(await firstValueFrom(codes.signUpMode(ME))).toBe('open');
    });

    it('is off when the server forbids it', async () => {
      const { codes } = answering(refusal(403, { errcode: 'M_FORBIDDEN' }));

      expect(await firstValueFrom(codes.signUpMode(ME))).toBe('off');
    });

    it.each([
      ['429', refusal(429, { errcode: 'M_LIMIT_EXCEEDED' })],
      ['500', refusal(500, { errcode: 'M_UNKNOWN' })],
      ['401 without flows', refusal(401, { errcode: 'M_UNKNOWN_TOKEN' })],
      ['403 of another kind', refusal(403, { errcode: 'M_UNKNOWN' })],
      ['network failure', new ConnectionError('fetch failed')],
    ])('is not known after a %s', async (_name, error) => {
      const { codes } = answering(error);

      expect(await firstValueFrom(codes.signUpMode(ME))).toBeNull();
    });

    it('is not known when the server just signs up', async () => {
      const { codes } = setup();

      expect(await firstValueFrom(codes.signUpMode(ME))).toBeNull();
    });

    it('fails without a client, like the other requests', async () => {
      const { codes, request } = setup();

      await expect(
        firstValueFrom(codes.signUpMode('@other:hs')),
      ).rejects.toEqual(new ServerAdminError('not-signed-in'));
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe('with a separate admin access', () => {
    const limits = { accounts: 1, days: 7 };

    it.each([
      [ME, 'the sign-in service'],
      [OTHER, 'the homeserver'],
    ])('leaves the codes to whoever keeps them: %s, %s', async (accountId) => {
      const keepers: Record<string, ReturnType<typeof fakeCodes>> = {
        [ME]: fakeCodes(),
        [OTHER]: fakeCodes(),
      };
      const session = vi.fn((id: string) => (id === ME ? {} : null));
      TestBed.configureTestingModule({
        providers: [
          MockProvider(ServerAdminSessionsService, {
            sessionOf: session as never,
          }),
          MockProvider(MasCodes, keepers[ME]),
          MockProvider(HomeserverCodes, keepers[OTHER]),
        ],
      });
      const codes = TestBed.inject(ServerAdminSignUpCodesService);

      const requests: Observable<unknown>[] = [
        codes.codes(accountId),
        codes.create(accountId, limits),
        codes.retire(accountId, 'id'),
        codes.signUpMode(accountId),
      ];
      expect(session).not.toHaveBeenCalled();
      for (const request of requests) await firstValueFrom(request);

      const { [accountId]: used } = keepers;
      expect(used.codes).toHaveBeenCalledExactlyOnceWith(accountId);
      expect(used.create).toHaveBeenCalledExactlyOnceWith(accountId, limits);
      expect(used.retire).toHaveBeenCalledExactlyOnceWith(accountId, 'id');
      expect(used.signUpMode).toHaveBeenCalledExactlyOnceWith(accountId);
      const other = keepers[accountId === ME ? OTHER : ME];
      for (const command of Object.values(other)) {
        expect(command).not.toHaveBeenCalled();
      }
    });
  });
});
