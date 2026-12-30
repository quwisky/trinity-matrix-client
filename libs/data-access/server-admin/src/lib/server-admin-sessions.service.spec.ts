import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  FeatureFlagsService,
  SecureStorageService,
  SessionStorageService,
} from '@trinity/platform-native';
import { HttpApiEvent, MatrixError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RESTORE } from './account-restore.port';
import { grantFor, stubAdminNetwork } from './admin-session.spec-harness';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:hs';
const OTHER = '@other:hs';

/** Every way to write to storage. */
const written = vi.fn();

function setup({ signedIn = [ME, OTHER], phase = 'settled' } = {}) {
  const chatClients = new Map(signedIn.map((id) => [id, { chatOf: id }]));
  const accountIds = signal<readonly string[]>(signedIn);
  const restarting = signal<ReadonlySet<string>>(new Set());
  const serverAdmin = signal(true);
  const restore = {
    state: signal({ phase }),
    hasActiveAccount: signal(signedIn.length > 0),
    restoringAccountIds: signal<ReadonlySet<string>>(new Set()),
  };
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MatrixClientService, {
        accountIds,
        restarting,
        clientFor: (id: string) => (chatClients.get(id) ?? null) as never,
      }),
      MockProvider(FeatureFlagsService, { serverAdmin }),
      MockProvider(SessionStorageService, {
        persistForEstablishment: written,
        setActiveForEstablishment: written,
        restoreActiveAfterFailedEstablishment: written,
        confirmCryptoStore: written,
        setActive: written,
        updateTokens: written,
        updateOidcBinding: written,
      }),
      MockProvider(SecureStorageService, { set: written }),
      { provide: ACCOUNT_RESTORE, useValue: restore },
    ],
  });
  const sessions = TestBed.inject(ServerAdminSessionsService);
  const ended: string[] = [];
  sessions.ended$.subscribe((id) => ended.push(id));
  return {
    sessions,
    ended,
    restore,
    restarting,
    accountIds,
    serverAdmin,
    chatClientOf: (id: string) => chatClients.get(id),
  };
}

describe('ServerAdminSessionsService', () => {
  let network: ReturnType<typeof stubAdminNetwork>;

  beforeEach(() => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(written);
    network = stubAdminNetwork();
  });
  afterEach(() => {
    expect(written).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("picks an account's admin client while it has one, and its chat client otherwise", () => {
    const { sessions, ended, chatClientOf } = setup();
    expect(sessions.sessionOf(ME)).toBeNull();
    expect(sessions.clientFor(ME)).toBe(chatClientOf(ME));

    sessions.begin(grantFor(ME));
    const session = sessions.sessionOf(ME);
    expect(session?.client.getAccessToken()).toBe('at-1');
    expect(sessions.clientFor(ME)).toBe(session?.client);
    expect(sessions.clientFor(OTHER)).toBe(chatClientOf(OTHER));
    expect(sessions.clientFor('@gone:hs')).toBeNull();

    sessions.end(ME);
    expect(sessions.sessionOf(ME)).toBeNull();
    expect(sessions.clientFor(ME)).toBe(chatClientOf(ME));
    expect(ended).toEqual([ME]);
  });

  it('revokes both tokens when the access ends', async () => {
    const { sessions } = setup();
    sessions.begin(grantFor(ME));

    sessions.end(ME);

    await vi.waitFor(() =>
      expect([...network.revoked].sort()).toEqual(['at-1', 'rt-1']),
    );
  });

  it('ends silently although revoking fails', async () => {
    const logged = (['debug', 'log', 'info', 'warn', 'error'] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    network.revocation = 'down';
    const { sessions } = setup();
    sessions.begin(grantFor(ME));

    sessions.end(ME);

    expect(sessions.sessionOf(ME)).toBeNull();
    await vi.waitFor(() => expect(network.revoked).toHaveLength(2));
    // A rejection nobody handled would fail the run.
    await new Promise((done) => setTimeout(done));
    for (const method of logged) expect(method).not.toHaveBeenCalled();
  });

  it('ends nothing for an account without an access', () => {
    const { sessions, ended } = setup();

    sessions.end(ME);

    expect(ended).toEqual([]);
    expect(network.addresses).toEqual([]);
  });

  it('replaces and revokes an earlier access', async () => {
    const { sessions, ended } = setup();
    sessions.begin(grantFor(ME));

    sessions.begin(
      grantFor(ME, { accessToken: 'new-at', refreshToken: 'new-rt' }),
    );

    expect(sessions.sessionOf(ME)?.client.getAccessToken()).toBe('new-at');
    await vi.waitFor(() =>
      expect([...network.revoked].sort()).toEqual(['at-1', 'rt-1']),
    );
    expect(ended).toEqual([]);
  });

  it.each([
    ['ends', (sessions: ServerAdminSessionsService) => sessions.end(ME)],
    [
      'is replaced',
      (sessions: ServerAdminSessionsService) =>
        sessions.begin(
          grantFor(ME, { accessToken: 'new-at', refreshToken: 'new-rt' }),
        ),
    ],
  ])(
    'revokes tokens that a renewal brings after the access %s',
    async (_how, close) => {
      let release!: () => void;
      network.renewalHeld = new Promise((done) => (release = done));
      const { sessions } = setup();
      sessions.begin(grantFor(ME));
      const renewed = sessions.sessionOf(ME)!.client.http.refreshOAuthTokens();
      await vi.waitFor(() => expect(network.renewed).toEqual(['rt-1']));

      close(sessions);
      await vi.waitFor(() => expect(network.revoked).toHaveLength(2));
      release();
      await renewed;

      await vi.waitFor(() =>
        expect([...network.revoked].sort()).toEqual([
          'at-1',
          'at-2',
          'rt-1',
          'rt-2',
        ]),
      );
    },
  );

  it('ends every access when server administration is turned off', () => {
    const { sessions, ended, serverAdmin } = setup();
    sessions.begin(grantFor(ME));
    sessions.begin(grantFor(OTHER));
    TestBed.tick();
    expect(ended).toEqual([]);

    serverAdmin.set(false);
    TestBed.tick();

    expect(ended).toEqual([ME, OTHER]);
    expect(sessions.endedByServer().size).toBe(0);
  });

  it('ends only the access of an account that left', () => {
    const { sessions, ended, accountIds } = setup();
    sessions.begin(grantFor(ME));
    sessions.begin(grantFor(OTHER));

    accountIds.set([ME]);
    TestBed.tick();

    expect(ended).toEqual([OTHER]);
    expect(sessions.sessionOf(ME)).not.toBeNull();
  });

  describe('begun before the accounts are restored', () => {
    it.each(['idle', 'restoring', 'cancelled', 'failed'])(
      'stays while the start is %s, and ends once it settles without the account',
      (phase) => {
        const { sessions, ended, restore, accountIds } = setup({
          signedIn: [],
          phase,
        });
        sessions.begin(grantFor(ME));
        TestBed.tick();
        expect(sessions.sessionOf(ME)).not.toBeNull();

        accountIds.set([OTHER]);
        restore.hasActiveAccount.set(true);
        restore.state.set({ phase: 'settled' });
        TestBed.tick();

        expect(ended).toEqual([ME]);
      },
    );

    it('stays once the account is restored', () => {
      const { sessions, ended, restore, accountIds } = setup({
        signedIn: [],
        phase: 'restoring',
      });
      sessions.begin(grantFor(ME));
      TestBed.tick();

      accountIds.set([ME]);
      restore.hasActiveAccount.set(true);
      restore.state.set({ phase: 'settled' });
      TestBed.tick();

      expect(ended).toEqual([]);
    });

    it('stays for an inactive account after the active one is back', () => {
      const { sessions, ended, restore } = setup({
        signedIn: [OTHER],
        phase: 'restoring',
      });
      sessions.begin(grantFor(ME));
      TestBed.tick();
      expect(ended).toEqual([]);

      restore.state.set({ phase: 'settled' });
      restore.restoringAccountIds.set(new Set([ME]));
      TestBed.tick();
      expect(ended).toEqual([]);

      restore.restoringAccountIds.set(new Set());
      TestBed.tick();
      expect(ended).toEqual([ME]);
    });
  });

  it('stays while the account restarts', () => {
    const { sessions, ended, restarting, accountIds } = setup();
    sessions.begin(grantFor(ME));

    restarting.set(new Set([ME]));
    accountIds.set([OTHER]);
    TestBed.tick();
    expect(ended).toEqual([]);

    restarting.set(new Set());
    TestBed.tick();
    expect(ended).toEqual([ME]);
  });

  it.each([
    [
      'the SDK says it is over',
      (sessions: ServerAdminSessionsService) =>
        sessions
          .sessionOf(ME)!
          .client.emit(HttpApiEvent.SessionLoggedOut, new MatrixError({}, 401)),
    ],
    [
      'a request was refused',
      (sessions: ServerAdminSessionsService) =>
        sessions.refused(ME, sessions.sessionOf(ME)!.client),
    ],
  ])('remembers that the server ended the access when %s', (_when, refuse) => {
    const { sessions } = setup();
    const endedByServerThen: boolean[] = [];
    sessions.ended$.subscribe((id) =>
      endedByServerThen.push(sessions.endedByServer().has(id)),
    );
    sessions.begin(grantFor(ME));

    refuse(sessions);

    expect(sessions.sessionOf(ME)).toBeNull();
    expect(endedByServerThen).toEqual([true]);

    sessions.begin(grantFor(ME));
    expect(sessions.endedByServer().size).toBe(0);

    sessions.end(ME);
    expect(sessions.endedByServer().size).toBe(0);
  });

  it('ignores what the server says about an earlier client', () => {
    const { sessions, ended } = setup();
    sessions.begin(grantFor(ME));
    const { client } = sessions.sessionOf(ME)!;
    sessions.begin(grantFor(ME));

    sessions.refused(ME, client);
    client.emit(HttpApiEvent.SessionLoggedOut, new MatrixError({}, 401));

    expect(sessions.sessionOf(ME)).not.toBeNull();
    expect(sessions.endedByServer().size).toBe(0);
    expect(ended).toEqual([]);
  });
});
