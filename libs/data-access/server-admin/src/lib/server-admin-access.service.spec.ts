import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConnectionError, HTTPError, MatrixError, Method } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { NEVER, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import { ACCOUNT_RESTORE } from './account-restore.port';
import {
  forbidden,
  grantFor,
  plain401,
  stubAdminNetwork,
} from './admin-session.spec-harness';
import { ServerAdminAccessService } from './server-admin-access.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { SERVER_SIGN_IN, type ServerSignInKind } from './server-sign-in.port';

const ME = '@me:hs';
const OTHER = '@other:hs';

const matrixError = (errcode: string, status: number) =>
  new MatrixError({ errcode, error: 'x' }, status);

/**
 * A client whose server answers each request with the next of `answers`, then the last again. A
 * string is the body itself; anything else is sent as JSON.
 */
function fakeClient(...answers: unknown[]) {
  return {
    http: {
      authedRequest: vi.fn(async () => {
        const answer = await (answers.length > 1
          ? answers.shift()
          : answers[0]);
        if (answer instanceof Error) throw answer;
        return new Blob([
          typeof answer === 'string' ? answer : JSON.stringify(answer),
        ]);
      }),
    },
  };
}

/** An answer the test releases itself. */
function heldAnswer() {
  let release!: (body: unknown) => void;
  const answer = new Promise<unknown>((resolve) => (release = resolve));
  return { answer, release };
}

function setup(
  accounts: Record<string, ReturnType<typeof fakeClient>>,
  {
    flagOn = true,
    signIn = 'legacy' as ServerSignInKind,
    isMas = undefined as boolean | undefined,
  } = {},
) {
  const clients = new Map(Object.entries(accounts));
  const accountIds = signal<readonly string[]>([...clients.keys()]);
  const activeUserId = signal(ME);
  const serverAdmin = signal(flagOn);
  const accountManagementFor = vi.fn(() => of({ kind: signIn, isMas }));
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MatrixClientService, {
        accountIds,
        activeUserId,
        restarting: signal(new Set<string>()),
        clientFor: (id: string) => (clients.get(id) ?? null) as never,
      }),
      { provide: SERVER_SIGN_IN, useValue: { accountManagementFor } },
      MockProvider(FeatureFlagsService, { serverAdmin }),
      {
        provide: ACCOUNT_RESTORE,
        useValue: {
          state: signal({ phase: 'settled' }),
          hasActiveAccount: signal(true),
          restoringAccountIds: signal(new Set()),
        },
      },
    ],
  });
  const service = TestBed.inject(ServerAdminAccessService);
  TestBed.tick();
  return {
    service,
    sessions: TestBed.inject(ServerAdminSessionsService),
    accountManagementFor,
    serverAdmin,
    accessOf: (id: string) => service.access().get(id),
    setFlag: (on: boolean) => {
      serverAdmin.set(on);
      TestBed.tick();
    },
    replaceClient: (id: string, client: ReturnType<typeof fakeClient>) => {
      clients.set(id, client);
      accountIds.set([...clients.keys()]);
      TestBed.tick();
    },
    switchTo: (id: string) => {
      activeUserId.set(id);
      TestBed.tick();
    },
    signOut: (id: string) => {
      clients.delete(id);
      accountIds.set([...clients.keys()]);
      TestBed.tick();
    },
  };
}

describe('ServerAdminAccessService', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['200 with the own user', { name: ME }, 'legacy', 'admin'],
    ['403 M_FORBIDDEN', matrixError('M_FORBIDDEN', 403), 'legacy', 'not-admin'],
    [
      '403 on an OAuth server',
      matrixError('M_FORBIDDEN', 403),
      'oauth',
      'separate-sign-in',
    ],
    [
      '403, sign-in kind unknown',
      matrixError('M_FORBIDDEN', 403),
      'unknown',
      'unreachable',
    ],
    ['403 from a proxy', new HTTPError('x', 403), 'legacy', 'unavailable'],
    [
      '404 M_UNRECOGNIZED',
      matrixError('M_UNRECOGNIZED', 404),
      'legacy',
      'unavailable',
    ],
    [
      '404 M_NOT_FOUND',
      matrixError('M_NOT_FOUND', 404),
      'legacy',
      'unavailable',
    ],
    ['405', new HTTPError('x', 405), 'legacy', 'unavailable'],
    ['200 with a web page', '<!doctype html>', 'legacy', 'unavailable'],
    ['200 with nothing', '', 'legacy', 'unavailable'],
    ['200 with other JSON', { hello: 1 }, 'legacy', 'unavailable'],
    ['200 with null', null, 'legacy', 'unavailable'],
    ['200 with another user', { name: OTHER }, 'legacy', 'unavailable'],
    ['429', matrixError('M_LIMIT_EXCEEDED', 429), 'legacy', 'unreachable'],
    ['502', new HTTPError('x', 502), 'legacy', 'unreachable'],
    [
      '502 with a broken body labelled JSON',
      new SyntaxError('Unexpected token <'),
      'legacy',
      'unreachable',
    ],
    ['no connection', new ConnectionError('x'), 'legacy', 'unreachable'],
  ] as const)('%s', async (_answer, answer, signIn, expected) => {
    const { service, accessOf } = setup(
      { [ME]: fakeClient(answer) },
      { signIn },
    );
    expect(accessOf(ME)).toBeUndefined();

    await firstValueFrom(service.load(ME));

    expect(accessOf(ME)).toBe(expected);
  });

  it('is unreachable when how the server signs in cannot be looked up', async () => {
    const { service, accessOf, accountManagementFor } = setup({
      [ME]: fakeClient(matrixError('M_FORBIDDEN', 403)),
    });
    accountManagementFor.mockReturnValue(throwError(() => new Error('x')));

    await firstValueFrom(service.load(ME));

    expect(accessOf(ME)).toBe('unreachable');
  });

  it('is unreachable when the sign-in lookup stalls, and checks again on the next refresh', async () => {
    vi.useFakeTimers();
    const mine = fakeClient(matrixError('M_FORBIDDEN', 403));
    const { service, accessOf, accountManagementFor } = setup({ [ME]: mine });
    accountManagementFor.mockReturnValue(NEVER);
    service.load(ME).subscribe();

    await vi.advanceTimersByTimeAsync(29_999);
    expect(accessOf(ME)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(accessOf(ME)).toBe('unreachable');

    service.refresh(ME).subscribe();
    expect(mine.http.authedRequest).toHaveBeenCalledTimes(2);
  });

  it('asks how the server signs in only after M_FORBIDDEN', async () => {
    const { service, accountManagementFor } = setup({
      [ME]: fakeClient({ name: ME }),
      [OTHER]: fakeClient(matrixError('M_FORBIDDEN', 403)),
    });

    await firstValueFrom(service.loadAll());

    expect(accountManagementFor).toHaveBeenCalledExactlyOnceWith(OTHER);
  });

  it("asks for the account's own user, through its own client", async () => {
    const mine = fakeClient({ name: ME });
    const other = fakeClient({ name: OTHER });
    const { service } = setup({ [ME]: mine, [OTHER]: other });

    await firstValueFrom(service.load(ME));

    expect(mine.http.authedRequest).toHaveBeenCalledExactlyOnceWith(
      Method.Get,
      '/v2/users/%40me%3Ahs',
      undefined,
      undefined,
      expect.objectContaining({
        prefix: '/_synapse/admin',
        rawResponseBody: true,
        headers: { Accept: 'application/json' },
      }),
    );
    expect(other.http.authedRequest).not.toHaveBeenCalled();
  });

  it('loads an account once, whatever the answer was', async () => {
    const mine = fakeClient(new ConnectionError('x'));
    const { service } = setup({ [ME]: mine });

    await firstValueFrom(service.load(ME));
    await firstValueFrom(service.load(ME));

    expect(mine.http.authedRequest).toHaveBeenCalledOnce();
  });

  it('shares one request between overlapping refreshes, and sends a new one after', async () => {
    const mine = fakeClient({ name: ME });
    const { service } = setup({ [ME]: mine });

    await Promise.all([
      firstValueFrom(service.refresh(ME)),
      firstValueFrom(service.refresh(ME)),
    ]);
    expect(mine.http.authedRequest).toHaveBeenCalledOnce();

    await firstValueFrom(service.refresh(ME));
    expect(mine.http.authedRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps the old value until a refresh lands', async () => {
    const { answer, release } = heldAnswer();
    const { service, accessOf } = setup({
      [ME]: fakeClient({ name: ME }, answer),
    });
    await firstValueFrom(service.load(ME));

    const refreshed = firstValueFrom(service.refresh(ME));
    expect(accessOf(ME)).toBe('admin');

    release({ hello: 1 });
    await refreshed;
    expect(accessOf(ME)).toBe('unavailable');
  });

  it('refreshes every account, already checked or not', async () => {
    const mine = fakeClient({ name: ME });
    const other = fakeClient({ name: OTHER });
    const { service, accessOf } = setup({ [ME]: mine, [OTHER]: other });
    await firstValueFrom(service.load(ME));

    await firstValueFrom(service.refreshAll());

    expect(mine.http.authedRequest).toHaveBeenCalledTimes(2);
    expect(accessOf(OTHER)).toBe('admin');
  });

  it('completes loadAll when no account is signed in', async () => {
    const { service } = setup({});

    await firstValueFrom(service.loadAll());

    expect(service.access().size).toBe(0);
  });

  it('sends nothing while the switch is off', async () => {
    const mine = fakeClient({ name: ME });
    const { service } = setup({ [ME]: mine }, { flagOn: false });

    await firstValueFrom(service.loadAll());
    await firstValueFrom(service.refreshAll());

    expect(mine.http.authedRequest).not.toHaveBeenCalled();
    expect(service.access().size).toBe(0);
  });

  it('forgets every answer when the switch goes off, and checks again once it is on', async () => {
    const mine = fakeClient({ name: ME });
    const { service, accessOf, setFlag } = setup({ [ME]: mine });
    await firstValueFrom(service.load(ME));

    setFlag(false);
    expect(service.access().size).toBe(0);

    setFlag(true);
    expect(service.access().size).toBe(0);
    await firstValueFrom(service.load(ME));
    expect(accessOf(ME)).toBe('admin');
    expect(mine.http.authedRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps nobody waiting for a stalled check once the switch goes off', async () => {
    const { service, setFlag } = setup({
      [ME]: fakeClient(new Promise(() => undefined)),
    });
    const one = firstValueFrom(service.refresh(ME));
    const all = firstValueFrom(service.refreshAll());

    setFlag(false);

    await expect(Promise.all([one, all])).resolves.toBeDefined();
    expect(service.access().size).toBe(0);
  });

  it('drops an answer that arrives after the switch went off', async () => {
    const { answer, release } = heldAnswer();
    const { service, serverAdmin } = setup({ [ME]: fakeClient(answer) });
    const checked = firstValueFrom(service.load(ME));

    // No tick: the answer lands before any effect has seen the switch.
    serverAdmin.set(false);
    release({ name: ME });
    await checked;

    expect(service.access().size).toBe(0);
  });

  it('drops an answer from before the switch went off and on again, and keeps the new check', async () => {
    const old = heldAnswer();
    const fresh = heldAnswer();
    const { service, accessOf, setFlag } = setup({
      [ME]: fakeClient(old.answer, fresh.answer),
    });
    const before = firstValueFrom(service.load(ME));
    setFlag(false);
    setFlag(true);
    const after = firstValueFrom(service.load(ME));

    old.release({ name: ME });
    await before;
    expect(accessOf(ME)).toBeUndefined();

    fresh.release({ hello: 1 });
    await after;
    expect(accessOf(ME)).toBe('unavailable');
  });

  it('drops an answer from a client that was replaced, and checks the new one', async () => {
    const { answer, release } = heldAnswer();
    const { service, accessOf, replaceClient } = setup({
      [ME]: fakeClient(answer),
    });
    const before = firstValueFrom(service.load(ME));

    replaceClient(ME, fakeClient({ hello: 1 }));
    await firstValueFrom(service.load(ME));
    release({ name: ME });
    await before;

    expect(accessOf(ME)).toBe('unavailable');
  });

  it('drops an answer that arrives after the account signed out', async () => {
    const { answer, release } = heldAnswer();
    const { service, signOut } = setup({ [ME]: fakeClient(answer) });
    const checked = firstValueFrom(service.load(ME));

    signOut(ME);
    release({ name: ME });
    await checked;

    expect(service.access().size).toBe(0);
  });

  it('forgets an account whose client was replaced or signed out', async () => {
    const { service, accessOf, replaceClient, signOut } = setup({
      [ME]: fakeClient({ name: ME }),
      [OTHER]: fakeClient({ name: OTHER }),
    });
    await firstValueFrom(service.loadAll());

    replaceClient(ME, fakeClient({ name: ME }));
    expect(accessOf(ME)).toBeUndefined();
    expect(accessOf(OTHER)).toBe('admin');

    signOut(OTHER);
    expect(accessOf(OTHER)).toBeUndefined();
  });

  it('publishes nothing new when an account switch outdates no answer', async () => {
    const { service, switchTo } = setup({
      [ME]: fakeClient({ name: ME }),
      [OTHER]: fakeClient({ name: OTHER }),
    });
    await firstValueFrom(service.loadAll());
    const before = service.access();

    switchTo(OTHER);

    expect(service.access()).toBe(before);
    expect(before.size).toBe(2);
  });

  it('does nothing for an account that is not signed in', async () => {
    const { service } = setup({});

    await firstValueFrom(service.refresh(ME));

    expect(service.access().size).toBe(0);
  });

  describe('on a server that signs in through MAS', () => {
    afterEach(() => vi.unstubAllGlobals());

    const setupMas = (chat = fakeClient(matrixError('M_FORBIDDEN', 403))) => ({
      ...setup({ [ME]: chat }, { signIn: 'oauth', isMas: true }),
      chat,
    });
    const me = () => Response.json({ name: ME });

    it('asks for an admin sign-in when the ordinary one is refused', async () => {
      const { service, accessOf } = setupMas();

      await firstValueFrom(service.load(ME));

      expect(accessOf(ME)).toBe('sign-in-needed');
    });

    it('checks anew with the admin access', async () => {
      const network = stubAdminNetwork(me);
      const { service, sessions, accessOf, chat } = setupMas();
      await firstValueFrom(service.load(ME));

      sessions.begin(grantFor(ME));
      TestBed.tick();
      expect(accessOf(ME)).toBeUndefined();

      await firstValueFrom(service.load(ME));
      expect(accessOf(ME)).toBe('admin');
      expect(network.asked).toEqual([
        'GET /_synapse/admin/v2/users/%40me%3Ahs at-1',
      ]);
      expect(chat.http.authedRequest).toHaveBeenCalledOnce();
    });

    it('needs a new sign-in once the access ends, without asking the server', async () => {
      stubAdminNetwork(me);
      const { service, sessions, accessOf, chat } = setupMas();
      sessions.begin(grantFor(ME));
      await firstValueFrom(service.load(ME));

      sessions.end(ME);

      expect(accessOf(ME)).toBe('sign-in-needed');
      TestBed.tick();
      await firstValueFrom(service.load(ME));
      expect(accessOf(ME)).toBe('sign-in-needed');
      expect(chat.http.authedRequest).not.toHaveBeenCalled();
    });

    it('ends the access of somebody who is no admin, and keeps saying so until the next check', async () => {
      stubAdminNetwork(forbidden);
      const { service, sessions, accessOf, accountManagementFor } = setupMas();
      sessions.begin(grantFor(ME));

      await firstValueFrom(service.load(ME));
      TestBed.tick();
      await firstValueFrom(service.load(ME));

      expect(accessOf(ME)).toBe('not-admin');
      expect(sessions.sessionOf(ME)).toBeNull();
      expect(sessions.endedByServer().size).toBe(0);
      expect(accountManagementFor).not.toHaveBeenCalled();

      await firstValueFrom(service.refresh(ME));
      expect(accessOf(ME)).toBe('sign-in-needed');
    });

    it('needs a new sign-in when the server no longer accepts the access', async () => {
      stubAdminNetwork(plain401);
      const { service, sessions, accessOf } = setupMas();
      sessions.begin(grantFor(ME));

      await firstValueFrom(service.load(ME));

      expect(accessOf(ME)).toBe('sign-in-needed');
      expect(sessions.endedByServer()).toEqual(new Set([ME]));
    });

    it.each([
      ['ended', (sessions: ServerAdminSessionsService) => sessions.end(ME)],
      [
        'was replaced',
        (sessions: ServerAdminSessionsService) => sessions.begin(grantFor(ME)),
      ],
    ])('drops the answer of an access that %s', async (_how, outdate) => {
      let answer!: (response: Response) => void;
      stubAdminNetwork(() => new Promise((resolve) => (answer = resolve)));
      const { service, sessions, accessOf } = setupMas();
      sessions.begin(grantFor(ME));
      const checked = firstValueFrom(service.load(ME));
      await vi.waitFor(() => expect(answer).toBeDefined());

      outdate(sessions);
      const before = accessOf(ME);
      answer(me());
      await checked;

      expect(before).not.toBe('admin');
      expect(accessOf(ME)).toBe(before);
    });

    it('says nothing about an account that left with its access', async () => {
      stubAdminNetwork(me);
      const { service, sessions, signOut } = setupMas();
      sessions.begin(grantFor(ME));
      await firstValueFrom(service.load(ME));

      signOut(ME);

      expect(sessions.sessionOf(ME)).toBeNull();
      expect(service.access().size).toBe(0);
    });
  });
});
