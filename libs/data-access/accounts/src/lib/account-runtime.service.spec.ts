import { TestBed } from '@angular/core/testing';
import { ErrorHandler, computed, signal } from '@angular/core';
import { MATRIX_REQUEST_TIMEOUT_MS } from '@trinity/data-access/matrix-client';
import { ProjectionRuntime } from '@trinity/runtime/projection';
import {
  NEVER,
  Observable,
  Subject,
  defer,
  firstValueFrom,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_RESTORE_POLICY,
  ACCOUNT_RUNTIME_ADAPTER,
  type AccountRuntimeAdapter,
  type AdapterAccountEstablishmentOutcome,
  type AdapterAccountRestoreOutcome,
  type AdapterAccountSwitchOutcome,
  type SavedAccountsSnapshot,
} from './account-runtime.adapter';
import { AuthenticatedAccountGrant } from './authenticated-account-grant';
import type {
  AccountEstablishmentIntent,
  AccountRestoreOutcome,
  AccountRestoreRole,
  AccountSignOutOutcome,
  InstallationResetOutcome,
  NewDeviceEstablishment,
} from './account-runtime.models';
import { AccountRuntimeService } from './account-runtime.service';

interface TestAdapter {
  readonly adapter: AccountRuntimeAdapter;
  readonly activeAccountId: ReturnType<typeof signal<string | null>>;
  readonly readSavedAccounts: ReturnType<typeof vi.fn>;
  readonly sweepNativeTokens: ReturnType<typeof vi.fn>;
  readonly restoreAccount: ReturnType<typeof vi.fn>;
  readonly establishAccount: ReturnType<typeof vi.fn>;
  readonly prepareActiveAccount: ReturnType<typeof vi.fn>;
  readonly commitActiveAccount: ReturnType<typeof vi.fn>;
  readonly newDevices: Subject<NewDeviceEstablishment>;
}

function testAdapter(
  snapshot: SavedAccountsSnapshot,
  restore: (
    accountId: string,
    role: AccountRestoreRole,
  ) => Observable<AdapterAccountRestoreOutcome> = () => of({ kind: 'ready' }),
): TestAdapter {
  const activeAccountId = signal<string | null>(null);
  const readSavedAccounts = vi.fn(() => of(snapshot));
  const sweepNativeTokens = vi.fn(() => of(void 0));
  const restoreAccount = vi.fn((accountId: string, role: AccountRestoreRole) =>
    restore(accountId, role).pipe(
      tap((outcome) => {
        if (role === 'active' && outcome.kind === 'ready') {
          activeAccountId.set(accountId);
        }
      }),
    ),
  );
  const establishAccount = vi.fn(
    (_grant: AuthenticatedAccountGrant, _intent: AccountEstablishmentIntent) =>
      of<AdapterAccountEstablishmentOutcome>({ kind: 'ready' }),
  );
  const prepareActiveAccount = vi.fn(() =>
    of<AdapterAccountSwitchOutcome>({ kind: 'ready' }),
  );
  const commitActiveAccount = vi.fn((accountId: string) =>
    of<AdapterAccountSwitchOutcome>({ kind: 'ready' }).pipe(
      tap(() => activeAccountId.set(accountId)),
    ),
  );
  const signOutAccount = vi.fn((accountId: string) =>
    of({
      kind: 'ready' as const,
      accountId,
      activeAccountId: '@survivor:hs',
      remainingAccountIds: ['@survivor:hs'],
    }),
  );
  const retrySignOutCleanup = vi.fn((accountId: string) =>
    of({
      kind: 'ready' as const,
      accountId,
      activeAccountId: '@survivor:hs',
      remainingAccountIds: ['@survivor:hs'],
    }),
  );
  const retrySignOutLeftovers = vi.fn(
    (accountId: string): Observable<AccountSignOutOutcome> =>
      of({
        kind: 'ready',
        accountId,
        activeAccountId: '@survivor:hs',
        remainingAccountIds: ['@survivor:hs'],
      }),
  );
  const removeDeletedAccount = vi.fn((accountId: string) =>
    of({
      kind: 'ready' as const,
      accountId,
      activeAccountId: '@survivor:hs',
      remainingAccountIds: ['@survivor:hs'],
    }),
  );
  const resetInstallation = vi.fn(() => of({ kind: 'ready' as const }));
  const retryInstallationCleanup = vi.fn(() => of({ kind: 'ready' as const }));
  const newDevices = new Subject<NewDeviceEstablishment>();
  return {
    activeAccountId,
    newDevices,
    readSavedAccounts,
    sweepNativeTokens,
    restoreAccount,
    establishAccount,
    prepareActiveAccount,
    commitActiveAccount,
    adapter: {
      activeAccountId: activeAccountId.asReadonly(),
      sweepOrphanedStores: () => of(void 0),
      sweepNativeTokens,
      readSavedAccounts,
      restoreAccount,
      establishAccount,
      prepareActiveAccount,
      commitActiveAccount,
      signOutAccount,
      retrySignOutCleanup,
      retrySignOutLeftovers,
      removeDeletedAccount,
      resetInstallation,
      retryInstallationCleanup,
      newDevices: newDevices.asObservable(),
    },
  };
}

function grant(accessToken = 'access'): AuthenticatedAccountGrant {
  return AuthenticatedAccountGrant.issue({
    baseUrl: 'https://hs',
    userId: '@new:hs',
    deviceId: 'DEVICE',
    accessToken,
  });
}

const activeIntent = {
  placement: 'active',
  accountRecord: 'upsert',
} satisfies AccountEstablishmentIntent;

function setup(test: TestAdapter, timeoutMs = 50): AccountRuntimeService {
  TestBed.configureTestingModule({
    providers: [
      AccountRuntimeService,
      { provide: ACCOUNT_RUNTIME_ADAPTER, useValue: test.adapter },
      {
        provide: ACCOUNT_RESTORE_POLICY,
        useValue: { timeoutMs, concurrency: 4 },
      },
    ],
  });
  return TestBed.inject(AccountRuntimeService);
}

/** An adapter whose Active Account is `@old:hs`, about to switch to another saved Account. */
function switching(accountIds = ['@old:hs', '@next:hs']) {
  const test = testAdapter({
    kind: 'available',
    activeAccountId: '@old:hs',
    accountIds,
  });
  test.activeAccountId.set('@old:hs');
  return test;
}

describe('AccountRuntimeService', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['the active Account', '@me:hs', 'active'],
    ['an inactive Account', '@other:hs', 'inactive'],
  ] as const)(
    'reports %s whose native crypto was lost as needing attention, and a retry restarts it in its role',
    async (_case, accountId, role) => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@me:hs',
        accountIds: ['@me:hs', '@other:hs'],
      });
      const cryptoLost = new Subject<AccountRestoreOutcome>();
      const runtime = setup({
        ...test,
        adapter: { ...test.adapter, cryptoLost: cryptoLost.asObservable() },
      });
      await firstValueFrom(runtime.restoreSavedAccounts());
      await vi.waitFor(() =>
        expect(runtime.restoringAccountIds().size).toBe(0),
      );
      const late = vi.fn();
      runtime.inactiveRestoreOutcomes.subscribe(late);

      const outcome = {
        accountId,
        role,
        kind: 'failed',
        failure: 'crypto-failure',
      } as const;
      cryptoLost.next(outcome);

      expect(late).toHaveBeenCalledExactlyOnceWith(outcome);
      // The active one stays the active one of the start's result.
      expect(runtime.state()).toMatchObject({
        phase: 'settled',
        result: { activeAccountId: '@me:hs' },
      });
      test.restoreAccount.mockClear();
      await expect(
        firstValueFrom(runtime.retryInactiveAccount(accountId)),
      ).resolves.toMatchObject({ accountId, role, kind: 'ready' });
      expect(test.restoreAccount).toHaveBeenCalledWith(accountId, role);
    },
  );

  it('retries a lost Active Account without switching back after the person switched away', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@me:hs',
      accountIds: ['@me:hs', '@other:hs'],
    });
    const cryptoLost = new Subject<AccountRestoreOutcome>();
    const runtime = setup({
      ...test,
      adapter: { ...test.adapter, cryptoLost: cryptoLost.asObservable() },
    });
    await firstValueFrom(runtime.restoreSavedAccounts());
    await vi.waitFor(() => expect(runtime.restoringAccountIds().size).toBe(0));
    cryptoLost.next({
      accountId: '@me:hs',
      role: 'active',
      kind: 'failed',
      failure: 'crypto-failure',
    });
    test.activeAccountId.set('@other:hs');
    test.restoreAccount.mockClear();

    await firstValueFrom(runtime.retryInactiveAccount('@me:hs'));

    expect(test.restoreAccount).toHaveBeenCalledWith('@me:hs', 'inactive');
    expect(runtime.activeAccountId()).toBe('@other:hs');
  });

  it('signs out an explicit Account and reports the coherent surviving Account set', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs', '@survivor:hs'],
    });
    const runtime = setup(test);

    const outcome = await firstValueFrom(
      runtime.signOutAccount('@outgoing:hs'),
    );

    expect(test.adapter.signOutAccount).toHaveBeenCalledWith('@outgoing:hs');
    expect(outcome).toEqual({
      kind: 'ready',
      accountId: '@outgoing:hs',
      activeAccountId: '@survivor:hs',
      remainingAccountIds: ['@survivor:hs'],
    });
  });

  it('joins identical sign-out attempts and rejects a conflicting installation reset', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    const pending = new Subject<
      ReturnType<AccountRuntimeAdapter['signOutAccount']> extends Observable<
        infer T
      >
        ? T
        : never
    >();
    vi.mocked(test.adapter.signOutAccount).mockReturnValue(pending);
    const runtime = setup(test);

    const first = firstValueFrom(runtime.signOutAccount('@outgoing:hs'));
    const second = firstValueFrom(runtime.signOutAccount('@outgoing:hs'));
    await expect(firstValueFrom(runtime.resetInstallation())).resolves.toEqual({
      kind: 'transition-in-progress',
      operation: 'signing-out-account',
    });
    expect(test.adapter.signOutAccount).toHaveBeenCalledOnce();

    pending.next({
      kind: 'ready',
      accountId: '@outgoing:hs',
      activeAccountId: null,
      remainingAccountIds: [],
    });
    pending.complete();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
  });

  it('keeps a destructive attempt owned after its UI observer detaches', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    const pending = new Subject<AccountSignOutOutcome>();
    vi.mocked(test.adapter.signOutAccount).mockReturnValue(pending);
    const runtime = setup(test);

    const observer = runtime.signOutAccount('@outgoing:hs').subscribe();
    observer.unsubscribe();

    await expect(firstValueFrom(runtime.resetInstallation())).resolves.toEqual({
      kind: 'transition-in-progress',
      operation: 'signing-out-account',
    });
    expect(test.adapter.signOutAccount).toHaveBeenCalledOnce();

    pending.next({
      kind: 'ready',
      accountId: '@outgoing:hs',
      activeAccountId: null,
      remainingAccountIds: [],
    });
    pending.complete();
    expect(runtime.lifecycle()).toMatchObject({
      phase: 'settled',
      operation: 'signing-out-account',
    });
  });

  it('replays current uncertainty when a UI reopens the owned attempt', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    const pending = new Subject<AccountSignOutOutcome>();
    vi.mocked(test.adapter.signOutAccount).mockReturnValue(pending);
    const runtime = setup(test);
    const first = firstValueFrom(runtime.signOutAccount('@outgoing:hs'));
    const uncertain = {
      kind: 'uncertain-cleanup' as const,
      accountId: '@outgoing:hs',
      issues: [],
      pending: [
        {
          scope: 'matrix-session' as const,
          recovery: 'retry-sign-out' as const,
        },
      ],
    };

    pending.next(uncertain);
    await expect(first).resolves.toEqual(uncertain);
    await expect(
      firstValueFrom(runtime.signOutAccount('@outgoing:hs')),
    ).resolves.toEqual(uncertain);
    expect(test.adapter.signOutAccount).toHaveBeenCalledOnce();

    pending.next({
      kind: 'ready',
      accountId: '@outgoing:hs',
      activeAccountId: null,
      remainingAccountIds: [],
    });
    pending.complete();
  });

  it('types an unexpected lifecycle adapter fault and releases its conflict', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    vi.mocked(test.adapter.signOutAccount).mockReturnValue(
      throwError(() => new Error('adapter defect')),
    );
    const runtime = setup(test);

    await expect(
      firstValueFrom(runtime.signOutAccount('@outgoing:hs')),
    ).resolves.toEqual({
      kind: 'failed',
      accountId: '@outgoing:hs',
      failure: 'local-state-unavailable',
      recovery: 'retry-sign-out',
    });
    await expect(firstValueFrom(runtime.resetInstallation())).resolves.toEqual({
      kind: 'ready',
    });
  });

  it('types a synchronous adapter fault and releases its conflict', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    vi.mocked(test.adapter.signOutAccount).mockImplementation(() => {
      throw new Error('adapter construction defect');
    });
    const runtime = setup(test);

    await expect(
      firstValueFrom(runtime.signOutAccount('@outgoing:hs')),
    ).resolves.toEqual({
      kind: 'failed',
      accountId: '@outgoing:hs',
      failure: 'local-state-unavailable',
      recovery: 'retry-sign-out',
    });
    await expect(firstValueFrom(runtime.resetInstallation())).resolves.toEqual({
      kind: 'ready',
    });
  });

  it('retries only settled installation residue after an owned partial attempt', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    vi.mocked(test.adapter.resetInstallation).mockReturnValueOnce(
      of({
        kind: 'partial-cleanup',
        issues: [
          {
            scope: 'preferences',
            recovery: 'retry-installation-reset',
          },
        ],
      }),
    );
    const runtime = setup(test);

    await firstValueFrom(runtime.resetInstallation());
    await firstValueFrom(runtime.resetInstallation());

    expect(test.adapter.resetInstallation).toHaveBeenCalledOnce();
    expect(test.adapter.retryInstallationCleanup).toHaveBeenCalledWith([
      { scope: 'preferences', recovery: 'retry-installation-reset' },
    ]);
  });

  it('erases everything again once an account signed in after a partial reset', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    vi.mocked(test.adapter.resetInstallation).mockReturnValueOnce(
      of({
        kind: 'partial-cleanup',
        issues: [
          {
            scope: 'service-worker',
            recovery: 'retry-installation-reset',
          },
        ],
      }),
    );
    const runtime = setup(test);

    await firstValueFrom(runtime.resetInstallation());
    await firstValueFrom(
      runtime.establishAuthenticatedAccount(grant(), activeIntent),
    );
    await firstValueFrom(runtime.resetInstallation());

    expect(test.adapter.resetInstallation).toHaveBeenCalledTimes(2);
    expect(test.adapter.retryInstallationCleanup).not.toHaveBeenCalled();
  });

  it('retries only settled residue when Account removal is requested again', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs', '@survivor:hs'],
    });
    vi.mocked(test.adapter.signOutAccount).mockReturnValueOnce(
      of({
        kind: 'partial-cleanup',
        accountId: '@outgoing:hs',
        activeAccountId: '@survivor:hs',
        remainingAccountIds: ['@survivor:hs'],
        issues: [{ scope: 'notifications', recovery: 'retry-sign-out' }],
      }),
    );
    const runtime = setup(test);

    await firstValueFrom(runtime.signOutAccount('@outgoing:hs'));
    await firstValueFrom(runtime.signOutAccount('@outgoing:hs'));

    expect(test.adapter.signOutAccount).toHaveBeenCalledOnce();
    expect(test.adapter.retrySignOutCleanup).toHaveBeenCalledWith(
      '@outgoing:hs',
      [{ scope: 'notifications', recovery: 'retry-sign-out' }],
    );
  });

  describe('retrying what a removal left over', () => {
    const leftover = {
      scope: 'matrix-session',
      recovery: 'retry-sign-out',
    } as const;

    it('runs the leftovers and never a removal', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@outgoing:hs',
        accountIds: ['@outgoing:hs', '@survivor:hs'],
      });
      vi.mocked(test.adapter.signOutAccount).mockReturnValueOnce(
        of({
          kind: 'partial-cleanup',
          accountId: '@outgoing:hs',
          activeAccountId: '@survivor:hs',
          remainingAccountIds: ['@survivor:hs'],
          issues: [leftover],
        }),
      );
      const runtime = setup(test);
      await firstValueFrom(runtime.signOutAccount('@outgoing:hs'));

      await expect(
        firstValueFrom(runtime.retrySignOut('@outgoing:hs')),
      ).resolves.toMatchObject({ kind: 'ready' });

      expect(
        test.adapter.retrySignOutLeftovers,
      ).toHaveBeenCalledExactlyOnceWith('@outgoing:hs', [leftover]);
      expect(test.adapter.signOutAccount).toHaveBeenCalledOnce();
    });

    it('does nothing for an account no removal left anything of', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@live:hs',
        accountIds: ['@live:hs'],
      });
      const runtime = setup(test);

      await expect(
        firstValueFrom(runtime.retrySignOut('@live:hs')),
      ).resolves.toMatchObject({
        kind: 'failed',
        failure: 'account-unavailable',
      });
      expect(test.adapter.signOutAccount).not.toHaveBeenCalled();
      expect(test.adapter.retrySignOutLeftovers).not.toHaveBeenCalled();
    });
  });

  describe('removing a deleted account', () => {
    function deletingRuntime() {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@deleted:hs',
        accountIds: ['@deleted:hs', '@survivor:hs'],
      });
      const pending = new Subject<AccountSignOutOutcome>();
      vi.mocked(test.adapter.removeDeletedAccount).mockReturnValue(pending);
      return { test, pending, runtime: setup(test) };
    }

    it('retries what the deletion left behind', async () => {
      const { test, runtime } = deletingRuntime();
      const left = {
        kind: 'partial-cleanup' as const,
        accountId: '@deleted:hs',
        activeAccountId: '@survivor:hs',
        remainingAccountIds: ['@survivor:hs'],
        issues: [{ scope: 'preferences', recovery: 'retry-sign-out' }] as const,
      };
      vi.mocked(test.adapter.removeDeletedAccount).mockReturnValue(of(left));
      await firstValueFrom(runtime.removeDeletedAccount('@deleted:hs'));

      await firstValueFrom(runtime.retrySignOut('@deleted:hs'));

      expect(test.adapter.retrySignOutLeftovers).toHaveBeenCalledWith(
        '@deleted:hs',
        left.issues,
      );
    });

    it('blocks sign-out, reset, switching and establishment while it runs', async () => {
      const { test, pending, runtime } = deletingRuntime();

      runtime.removeDeletedAccount('@deleted:hs').subscribe();

      expect(runtime.lifecycleBusy()).toBe(true);
      expect(runtime.deletionBlocker()).toBe('deleting-account');
      await expect(
        firstValueFrom(runtime.signOutAccount('@survivor:hs')),
      ).resolves.toEqual({
        kind: 'transition-in-progress',
        accountId: '@survivor:hs',
        operation: 'deleting-account',
      });
      await expect(
        firstValueFrom(runtime.resetInstallation()),
      ).resolves.toEqual({
        kind: 'transition-in-progress',
        operation: 'deleting-account',
      });
      await expect(
        firstValueFrom(runtime.switchActiveAccount('@survivor:hs')),
      ).resolves.toMatchObject({ kind: 'transition-in-progress' });
      await expect(
        firstValueFrom(
          runtime.establishAuthenticatedAccount(grant(), activeIntent),
        ),
      ).resolves.toMatchObject({ kind: 'transition-in-progress' });
      expect(test.adapter.signOutAccount).not.toHaveBeenCalled();
      expect(test.adapter.resetInstallation).not.toHaveBeenCalled();

      pending.next({
        kind: 'ready',
        accountId: '@deleted:hs',
        activeAccountId: '@survivor:hs',
        remainingAccountIds: ['@survivor:hs'],
      });
      pending.complete();
      expect(runtime.lifecycleBusy()).toBe(false);
      expect(runtime.lifecycle()).toMatchObject({
        phase: 'settled',
        operation: 'deleting-account',
      });
    });

    it('waits for a running sign-out instead of starting', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@deleted:hs',
        accountIds: ['@deleted:hs', '@survivor:hs'],
      });
      vi.mocked(test.adapter.signOutAccount).mockReturnValue(NEVER);
      const runtime = setup(test);
      runtime.signOutAccount('@survivor:hs').subscribe();

      expect(runtime.deletionBlocker()).toBe('signing-out-account');
      await expect(
        firstValueFrom(runtime.removeDeletedAccount('@deleted:hs')),
      ).resolves.toEqual({
        kind: 'transition-in-progress',
        accountId: '@deleted:hs',
        operation: 'signing-out-account',
      });
      expect(test.adapter.removeDeletedAccount).not.toHaveBeenCalled();
    });

    it('reports no blocker when nothing is running', () => {
      const { runtime } = deletingRuntime();

      expect(runtime.deletionBlocker()).toBeNull();
    });
  });

  it('reports a destructive attempt as busy from its start until it settles', () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@outgoing:hs',
      accountIds: ['@outgoing:hs'],
    });
    const reset = new Subject<InstallationResetOutcome>();
    const signOut = new Subject<AccountSignOutOutcome>();
    vi.mocked(test.adapter.resetInstallation).mockReturnValue(reset);
    vi.mocked(test.adapter.signOutAccount).mockReturnValue(signOut);
    const runtime = setup(test);
    expect(runtime.lifecycleBusy()).toBe(false);

    runtime.resetInstallation().subscribe().unsubscribe();
    expect(runtime.lifecycleBusy()).toBe(true);
    // Still under way: a first, uncertain report settles nothing.
    reset.next({ kind: 'uncertain-cleanup', issues: [], pending: [] });
    expect(runtime.lifecycleBusy()).toBe(true);
    reset.next({ kind: 'partial-cleanup', issues: [] });
    expect(runtime.lifecycleBusy()).toBe(false);
    reset.complete();

    runtime.signOutAccount('@outgoing:hs').subscribe().unsubscribe();
    expect(runtime.lifecycleBusy()).toBe(true);
    signOut.error(new Error('the registry could not be read'));
    expect(runtime.lifecycleBusy()).toBe(false);
  });

  it('replays a settled reset instead of dispatching the destructive work again', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    const pending = new Subject<InstallationResetOutcome>();
    vi.mocked(test.adapter.resetInstallation).mockReturnValue(pending);
    const runtime = setup(test);
    const detached = runtime.resetInstallation().subscribe();
    detached.unsubscribe();

    pending.next({ kind: 'ready' });
    pending.complete();

    await expect(firstValueFrom(runtime.resetInstallation())).resolves.toEqual({
      kind: 'ready',
    });
    expect(test.adapter.resetInstallation).toHaveBeenCalledOnce();
  });

  it('settles once the Active Account is ready and restores inactive Accounts after it', async () => {
    const active = new Subject<AdapterAccountRestoreOutcome>();
    const inactive = new Subject<AdapterAccountRestoreOutcome>();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@inactive:hs', '@active:hs'],
      },
      (accountId) => (accountId === '@active:hs' ? active : inactive),
    );
    const runtime = setup(test);
    const late = vi.fn();
    runtime.inactiveRestoreOutcomes.subscribe(late);

    const resultPromise = firstValueFrom(runtime.restoreSavedAccounts());

    // Alone, so the active Account is first in the crypto setup queue.
    expect(test.restoreAccount.mock.calls).toEqual([['@active:hs', 'active']]);
    active.next({ kind: 'ready' });
    active.complete();

    const result = await resultPromise;
    expect(result.kind).toBe('restored');
    expect(runtime.hasActiveAccount()).toBe(true);
    expect(inactive.observed).toBe(true);
    expect(test.sweepNativeTokens).not.toHaveBeenCalled();
    const signIn = await firstValueFrom(
      runtime.establishAuthenticatedAccount(grant(), activeIntent),
    );
    expect(signIn.kind).toBe('transition-in-progress');
    expect(runtime.deletionBlocker()).toBe('restoring-accounts');
    await expect(
      firstValueFrom(runtime.switchActiveAccount('@inactive:hs')),
    ).resolves.toMatchObject({ kind: 'transition-in-progress' });

    inactive.next({ kind: 'failed', failure: 'transient-network' });
    inactive.complete();

    expect(late).toHaveBeenCalledExactlyOnceWith({
      kind: 'failed',
      failure: 'transient-network',
      accountId: '@inactive:hs',
      role: 'inactive',
    });
    expect(runtime.state()).toMatchObject({
      phase: 'settled',
      result: {
        kind: 'restored-with-inactive-failures',
        accounts: [
          { accountId: '@active:hs', kind: 'ready' },
          { accountId: '@inactive:hs', kind: 'failed' },
        ],
      },
    });
    expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
    expect(runtime.deletionBlocker()).toBeNull();
    await expect(
      firstValueFrom(
        runtime.establishAuthenticatedAccount(grant(), activeIntent),
      ),
    ).resolves.toMatchObject({ kind: 'ready' });
  });

  it('tells a waiting sign-in once the inactive Accounts are restored', async () => {
    const inactive = new Subject<AdapterAccountRestoreOutcome>();
    const runtime = setup(
      testAdapter(
        {
          kind: 'available',
          activeAccountId: '@active:hs',
          accountIds: ['@active:hs', '@slow:hs'],
        },
        (accountId) =>
          accountId === '@slow:hs' ? inactive : of({ kind: 'ready' }),
      ),
    );
    await firstValueFrom(runtime.restoreSavedAccounts());

    const signIn = firstValueFrom(
      runtime
        .whenRestored()
        .pipe(
          switchMap(() =>
            runtime.establishAuthenticatedAccount(grant(), activeIntent),
          ),
        ),
    );
    inactive.next({ kind: 'ready' });
    inactive.complete();

    await expect(signIn).resolves.toMatchObject({ kind: 'ready' });
  });

  it('records a crashed background restore as a retryable failure and releases the block', async () => {
    let brokenAttempt = 0;
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@broken:hs', '@healthy:hs'],
      },
      (accountId) =>
        accountId === '@broken:hs' && brokenAttempt++ === 0
          ? throwError(() => new Error('defect'))
          : of({ kind: 'ready' }),
    );
    const handleError = vi.fn();
    TestBed.configureTestingModule({
      providers: [{ provide: ErrorHandler, useValue: { handleError } }],
    });
    const runtime = setup(test);
    const late = vi.fn();
    runtime.inactiveRestoreOutcomes.subscribe(late);

    const result = await firstValueFrom(runtime.restoreSavedAccounts());

    expect(result.kind).toBe('restored');
    expect(handleError).toHaveBeenCalledWith(new Error('defect'));
    const crashed = {
      kind: 'failed',
      failure: 'unexpected',
      accountId: '@broken:hs',
      role: 'inactive',
    };
    expect(late).toHaveBeenCalledWith(crashed);
    expect(runtime.state()).toMatchObject({
      phase: 'settled',
      result: {
        kind: 'restored-with-inactive-failures',
        accounts: expect.arrayContaining([crashed]),
      },
    });
    expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
    expect(runtime.deletionBlocker()).toBeNull();

    await expect(
      firstValueFrom(runtime.retryInactiveAccount('@broken:hs')),
    ).resolves.toMatchObject({ kind: 'ready', accountId: '@broken:hs' });
    expect(runtime.state()).toMatchObject({ result: { kind: 'restored' } });
  });

  it('restores inactive Accounts inside the start when the Active Account is unavailable', async () => {
    vi.useFakeTimers();
    const inactive = new Subject<AdapterAccountRestoreOutcome>();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@inactive:hs'],
      },
      (accountId) => (accountId === '@active:hs' ? NEVER : inactive),
    );
    const runtime = setup(test, 50);
    const late = vi.fn();
    runtime.inactiveRestoreOutcomes.subscribe(late);
    const settled = vi.fn();

    runtime.restoreSavedAccounts().subscribe(settled);
    await vi.advanceTimersByTimeAsync(50);

    expect(inactive.observed).toBe(true);
    expect(settled).not.toHaveBeenCalled();
    inactive.next({ kind: 'ready' });
    inactive.complete();

    expect(settled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: 'active-account-unavailable',
        accounts: [
          expect.objectContaining({
            accountId: '@active:hs',
            kind: 'timed-out',
          }),
          expect.objectContaining({ accountId: '@inactive:hs', kind: 'ready' }),
        ],
      }),
    );
    expect(late).not.toHaveBeenCalled();
    expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
    // The recovery screen's "Retry startup" and "Sign in again" must not be refused.
    expect(runtime.deletionBlocker()).toBeNull();
    const retry = runtime.restoreSavedAccounts().subscribe();
    expect(test.readSavedAccounts).toHaveBeenCalledTimes(2);
    retry.unsubscribe();
  });

  describe('when the Active Account needs a new sign-in', () => {
    const lostKeys: AdapterAccountRestoreOutcome = {
      kind: 'failed',
      failure: 'crypto-store-key-lost',
    };
    const offline: AdapterAccountRestoreOutcome = {
      kind: 'failed',
      failure: 'transient-network',
    };

    function startWith(
      outcomes: Record<string, AdapterAccountRestoreOutcome>,
    ): TestAdapter {
      return testAdapter(
        {
          kind: 'available',
          activeAccountId: '@active:hs',
          accountIds: ['@broken:hs', '@active:hs', '@first:hs', '@second:hs'],
        },
        (accountId) => of(outcomes[accountId] ?? { kind: 'ready' }),
      );
    }

    it.each([{ kind: 'reauthentication-required' } as const, lostKeys])(
      'opens the first other Account that restored (%o)',
      async (outcome) => {
        const test = startWith({
          '@active:hs': outcome,
          '@broken:hs': offline,
        });
        const runtime = setup(test);

        const result = await firstValueFrom(runtime.restoreSavedAccounts());

        expect(result).toMatchObject({
          kind: 'restored-with-inactive-failures',
          activeAccountId: '@first:hs',
        });
        expect(result.accounts).toEqual([
          { ...outcome, accountId: '@active:hs', role: 'inactive' },
          { ...offline, accountId: '@broken:hs', role: 'inactive' },
          { kind: 'ready', accountId: '@first:hs', role: 'active' },
          { kind: 'ready', accountId: '@second:hs', role: 'inactive' },
        ]);
        expect(runtime.activeAccountId()).toBe('@first:hs');
        await expect(
          firstValueFrom(runtime.retryInactiveAccount('@active:hs')),
        ).resolves.toMatchObject({ accountId: '@active:hs' });
      },
    );

    it('stays blocked when no other Account restored', async () => {
      const test = startWith({
        '@active:hs': lostKeys,
        '@broken:hs': lostKeys,
        '@first:hs': offline,
        '@second:hs': offline,
      });

      await expect(
        firstValueFrom(setup(test).restoreSavedAccounts()),
      ).resolves.toMatchObject({
        kind: 'active-account-unavailable',
        activeAccountId: '@active:hs',
      });
      expect(test.commitActiveAccount).not.toHaveBeenCalled();
    });

    it('stays blocked when the other Account cannot be made active', async () => {
      const test = startWith({ '@active:hs': lostKeys });
      test.commitActiveAccount.mockReturnValue(
        of({ kind: 'failed', failure: 'local-state-unavailable' }),
      );

      await expect(
        firstValueFrom(setup(test).restoreSavedAccounts()),
      ).resolves.toMatchObject({
        kind: 'active-account-unavailable',
        activeAccountId: '@active:hs',
      });
    });
  });

  describe('restarting a live Account', () => {
    async function restartSetup() {
      const restart = new Subject<AdapterAccountRestoreOutcome>();
      const started = new Set<string>();
      const test = testAdapter(
        {
          kind: 'available',
          activeAccountId: '@me:hs',
          accountIds: ['@me:hs', '@other:hs'],
        },
        (accountId) => {
          if (!started.has(accountId)) {
            started.add(accountId);
            return of({ kind: 'ready' });
          }
          return restart;
        },
      );
      const runtime = setup(test);
      await firstValueFrom(runtime.restoreSavedAccounts());
      await vi.waitFor(() =>
        expect(runtime.restoringAccountIds().size).toBe(0),
      );
      test.restoreAccount.mockClear();
      return { test, restart, runtime };
    }

    it.each([
      ['@me:hs', 'active'],
      ['@other:hs', 'inactive'],
    ] as const)(
      'restartAccount starts the account again through the launch path (%s)',
      async (accountId, role) => {
        const { test, restart, runtime } = await restartSetup();
        const late = vi.fn();
        runtime.inactiveRestoreOutcomes.subscribe(late);

        const outcome = firstValueFrom(runtime.restartAccount(accountId));

        await vi.waitFor(() =>
          expect(test.restoreAccount).toHaveBeenCalledExactlyOnceWith(
            accountId,
            role,
          ),
        );
        expect(runtime.restoringAccountIds()).toEqual(new Set([accountId]));
        restart.next({ kind: 'ready' });
        restart.complete();
        await expect(outcome).resolves.toEqual({
          kind: 'ready',
          accountId,
          role,
        });
        expect(runtime.restoringAccountIds().size).toBe(0);
        expect(late).toHaveBeenCalledExactlyOnceWith({
          kind: 'ready',
          accountId,
          role,
        });
      },
    );

    it('a second restart joins the first', async () => {
      const { test, restart, runtime } = await restartSetup();

      const first = firstValueFrom(runtime.restartAccount('@other:hs'));
      const second = firstValueFrom(runtime.restartAccount('@other:hs'));
      restart.next({ kind: 'ready' });
      restart.complete();

      await expect(Promise.all([first, second])).resolves.toEqual([
        expect.objectContaining({ kind: 'ready', accountId: '@other:hs' }),
        expect.objectContaining({ kind: 'ready', accountId: '@other:hs' }),
      ]);
      expect(test.restoreAccount).toHaveBeenCalledTimes(1);
    });

    it('starts nothing for an account no longer saved', async () => {
      const { test, runtime } = await restartSetup();
      test.readSavedAccounts.mockReturnValue(
        of({
          kind: 'available',
          activeAccountId: '@me:hs',
          accountIds: ['@me:hs'],
        }),
      );

      await expect(
        firstValueFrom(runtime.restartAccount('@other:hs')),
      ).resolves.toEqual({ kind: 'unavailable' });
      expect(test.restoreAccount).not.toHaveBeenCalled();
    });

    it.each([
      ['@me:hs', 'active'],
      ['@other:hs', 'inactive'],
    ] as const)(
      'reports a restart of %s that failed, so its health shows Retry',
      async (accountId, role) => {
        const { restart, runtime } = await restartSetup();
        const late = vi.fn();
        runtime.inactiveRestoreOutcomes.subscribe(late);

        const outcome = firstValueFrom(runtime.restartAccount(accountId));
        await vi.waitFor(() => expect(restart.observed).toBe(true));
        restart.next({ kind: 'failed', failure: 'crypto-failure' });
        restart.complete();

        const failed = {
          kind: 'failed',
          failure: 'crypto-failure',
          accountId,
          role,
        } as const;
        await expect(outcome).resolves.toEqual(failed);
        expect(late).toHaveBeenCalledExactlyOnceWith(failed);
      },
    );

    describe('when closing the only live client leaves no Account active', () => {
      async function failedRestart(outcome: AdapterAccountRestoreOutcome) {
        const context = await restartSetup();
        const { test, restart, runtime } = context;
        const restarted = firstValueFrom(runtime.restartAccount('@me:hs'));
        await vi.waitFor(() => expect(restart.observed).toBe(true));
        test.activeAccountId.set(null);
        restart.next(outcome);
        restart.complete();
        await restarted;
        test.restoreAccount.mockClear();
        return context;
      }

      it.each([
        { kind: 'failed', failure: 'crypto-failure' },
        { kind: 'failed', failure: 'transient-network' },
      ] as const)(
        'keeps the Account waiting for its retry, which makes it active again (%o)',
        async (outcome) => {
          const { test, runtime } = await failedRestart(outcome);
          expect(runtime.activeRestartFailed()).toBe(true);
          test.restoreAccount.mockImplementation((accountId, role) => {
            if (role === 'active') test.activeAccountId.set(accountId);
            return of({ kind: 'ready' });
          });

          await firstValueFrom(runtime.retryInactiveAccount('@me:hs'));

          expect(test.restoreAccount).toHaveBeenCalledExactlyOnceWith(
            '@me:hs',
            'active',
          );
          expect(runtime.activeAccountId()).toBe('@me:hs');
          expect(runtime.activeRestartFailed()).toBe(false);
        },
      );

      it.each([
        { kind: 'reauthentication-required' },
        { kind: 'failed', failure: 'crypto-store-key-lost' },
      ] as const)(
        'does not wait for a retry when only a new sign-in helps (%o)',
        async (outcome) => {
          const { runtime } = await failedRestart(outcome);

          expect(runtime.activeRestartFailed()).toBe(false);
        },
      );

      it('stops waiting once the Account is signed out', async () => {
        const { runtime } = await failedRestart({
          kind: 'failed',
          failure: 'transient-network',
        });

        await firstValueFrom(runtime.signOutAccount('@me:hs'));

        expect(runtime.activeRestartFailed()).toBe(false);
      });
    });

    it('reports a restart that throws as an unexpected failure', async () => {
      const handleError = vi.fn();
      TestBed.configureTestingModule({
        providers: [{ provide: ErrorHandler, useValue: { handleError } }],
      });
      const { restart, runtime } = await restartSetup();
      const late = vi.fn();
      runtime.inactiveRestoreOutcomes.subscribe(late);

      const outcome = firstValueFrom(runtime.restartAccount('@other:hs'));
      await vi.waitFor(() => expect(restart.observed).toBe(true));
      restart.error(new Error('defect'));

      const failed = {
        kind: 'failed',
        failure: 'unexpected',
        accountId: '@other:hs',
        role: 'inactive',
      } as const;
      await expect(outcome).resolves.toEqual(failed);
      expect(late).toHaveBeenCalledExactlyOnceWith(failed);
      expect(handleError).toHaveBeenCalledWith(new Error('defect'));
    });

    it('is refused while a sign-out runs', async () => {
      const { test, runtime } = await restartSetup();
      vi.mocked(test.adapter.signOutAccount).mockReturnValue(NEVER);
      runtime.signOutAccount('@me:hs').subscribe();

      await expect(
        firstValueFrom(runtime.restartAccount('@other:hs')),
      ).resolves.toEqual({
        kind: 'transition-in-progress',
        operation: 'signing-out-account',
      });
      expect(test.restoreAccount).not.toHaveBeenCalled();
    });
  });

  describe('retrying a failed inactive Account', () => {
    function retrySetup(slow?: Subject<AdapterAccountRestoreOutcome>) {
      const retry = new Subject<AdapterAccountRestoreOutcome>();
      let failedAttempt = 0;
      const test = testAdapter(
        {
          kind: 'available',
          activeAccountId: '@active:hs',
          accountIds: slow
            ? ['@active:hs', '@failed:hs', '@other:hs', '@slow:hs']
            : ['@active:hs', '@failed:hs', '@other:hs'],
        },
        (accountId) => {
          if (accountId === '@slow:hs' && slow) return slow;
          if (accountId !== '@failed:hs') return of({ kind: 'ready' });
          return failedAttempt++ === 0
            ? of({ kind: 'failed', failure: 'transient-network' })
            : retry;
        },
      );
      return { test, retry, runtime: setup(test) };
    }

    it('reports it ready and no longer retries it once a sign-in brought it back', async () => {
      const { test, runtime } = retrySetup();
      await firstValueFrom(runtime.restoreSavedAccounts());
      await vi.waitFor(() =>
        expect(runtime.restoringInBackground()).toBe(false),
      );
      const late = vi.fn();
      runtime.inactiveRestoreOutcomes.subscribe(late);

      await firstValueFrom(
        runtime.establishAuthenticatedAccount(
          AuthenticatedAccountGrant.issue({
            baseUrl: 'https://hs',
            userId: '@failed:hs',
            deviceId: 'DEVICE',
            accessToken: 'access',
          }),
          activeIntent,
        ),
      );

      expect(late).toHaveBeenCalledExactlyOnceWith({
        kind: 'ready',
        accountId: '@failed:hs',
        role: 'active',
      });
      test.restoreAccount.mockClear();
      await expect(
        firstValueFrom(runtime.retryInactiveAccount('@failed:hs')),
      ).resolves.toEqual({ kind: 'unavailable' });
      expect(test.restoreAccount).not.toHaveBeenCalled();
    });

    it('publishes a retry that outlives the background run, and its end', async () => {
      const slow = new Subject<AdapterAccountRestoreOutcome>();
      const { retry, runtime } = retrySetup(slow);
      const restoring = computed(() => runtime.restoringInBackground());
      const ids = computed(() => [...runtime.restoringAccountIds()].sort());
      await firstValueFrom(runtime.restoreSavedAccounts());
      expect(ids()).toEqual(['@slow:hs']);

      runtime.retryInactiveAccount('@failed:hs').subscribe();
      expect(ids()).toEqual(['@failed:hs', '@slow:hs']);
      slow.next({ kind: 'ready' });
      slow.complete();
      expect(restoring()).toBe(true);
      expect(ids()).toEqual(['@failed:hs']);

      retry.next({ kind: 'ready' });
      retry.complete();
      expect(restoring()).toBe(false);
      expect(ids()).toEqual([]);
    });

    it('publishes a retry started after the background run', async () => {
      const { runtime } = retrySetup();
      const restoring = computed(() => runtime.restoringInBackground());
      await firstValueFrom(runtime.restoreSavedAccounts());
      expect(restoring()).toBe(false);

      runtime.retryInactiveAccount('@failed:hs').subscribe();

      expect(restoring()).toBe(true);
    });

    it('does not hold back a switch to another Account, only to the one retrying', async () => {
      const { runtime } = retrySetup();
      await firstValueFrom(runtime.restoreSavedAccounts());
      runtime.retryInactiveAccount('@failed:hs').subscribe();

      await expect(
        firstValueFrom(runtime.switchActiveAccount('@failed:hs')),
      ).resolves.toMatchObject({
        kind: 'transition-in-progress',
        operation: 'restoring-accounts',
      });
      await expect(
        firstValueFrom(runtime.switchActiveAccount('@other:hs')),
      ).resolves.toEqual({ kind: 'ready', accountId: '@other:hs' });
    });

    it('retries after a switch replaced the start in the runtime state', async () => {
      const { test, retry, runtime } = retrySetup();
      await firstValueFrom(runtime.restoreSavedAccounts());
      await firstValueFrom(runtime.switchActiveAccount('@other:hs'));
      expect(runtime.state().phase).toBe('switch-settled');

      const outcome = firstValueFrom(
        runtime.retryInactiveAccount('@failed:hs'),
      );
      retry.next({ kind: 'ready' });
      retry.complete();

      await expect(outcome).resolves.toMatchObject({
        kind: 'ready',
        accountId: '@failed:hs',
      });
      expect(test.restoreAccount).toHaveBeenCalledTimes(4);
    });

    it('keeps a failed Account retryable when its sign-out was refused', async () => {
      const { test, retry, runtime } = retrySetup();
      await firstValueFrom(runtime.restoreSavedAccounts());
      const otherSignOut = new Subject<AccountSignOutOutcome>();
      vi.mocked(test.adapter.signOutAccount).mockReturnValueOnce(otherSignOut);
      runtime.signOutAccount('@other:hs').subscribe();

      await expect(
        firstValueFrom(runtime.signOutAccount('@failed:hs')),
      ).resolves.toMatchObject({ kind: 'transition-in-progress' });
      otherSignOut.next({
        kind: 'ready',
        accountId: '@other:hs',
        activeAccountId: '@active:hs',
        remainingAccountIds: ['@active:hs', '@failed:hs'],
      });
      otherSignOut.complete();

      const outcome = firstValueFrom(
        runtime.retryInactiveAccount('@failed:hs'),
      );
      retry.next({ kind: 'ready' });
      retry.complete();
      await expect(outcome).resolves.toMatchObject({
        kind: 'ready',
        accountId: '@failed:hs',
      });
    });

    it('keeps the other failed Accounts retryable when the first Active Account leaves', async () => {
      const { retry, runtime } = retrySetup();
      await firstValueFrom(runtime.restoreSavedAccounts());
      await firstValueFrom(runtime.switchActiveAccount('@other:hs'));
      await firstValueFrom(runtime.signOutAccount('@active:hs'));

      const outcome = firstValueFrom(
        runtime.retryInactiveAccount('@failed:hs'),
      );
      retry.next({ kind: 'ready' });
      retry.complete();
      await expect(outcome).resolves.toMatchObject({
        kind: 'ready',
        accountId: '@failed:hs',
      });
    });

    it.each([
      [
        'signed out',
        (runtime: AccountRuntimeService) =>
          runtime.signOutAccount('@failed:hs'),
      ],
      [
        'removed',
        (runtime: AccountRuntimeService) =>
          runtime.removeDeletedAccount('@failed:hs'),
      ],
    ] as const)(
      'never restores an Account %s since the start again',
      async (_name, remove) => {
        const { test, runtime } = retrySetup();
        await firstValueFrom(runtime.restoreSavedAccounts());
        await firstValueFrom(remove(runtime));

        await expect(
          firstValueFrom(runtime.retryInactiveAccount('@failed:hs')),
        ).resolves.toEqual({ kind: 'unavailable' });
        expect(test.restoreAccount).toHaveBeenCalledTimes(3);
      },
    );
  });

  describe('switching while inactive Accounts restore in the background', () => {
    function backgroundSetup(settledOutcome: AdapterAccountRestoreOutcome) {
      const pending = new Subject<AdapterAccountRestoreOutcome>();
      const test = testAdapter(
        {
          kind: 'available',
          activeAccountId: '@active:hs',
          accountIds: ['@active:hs', '@settled:hs', '@pending:hs'],
        },
        (accountId) => {
          if (accountId === '@active:hs') return of({ kind: 'ready' });
          return accountId === '@settled:hs' ? of(settledOutcome) : pending;
        },
      );
      return { test, pending, runtime: setup(test) };
    }

    it('switches at once to an Account whose restore has settled', async () => {
      const { test, pending, runtime } = backgroundSetup({ kind: 'ready' });
      await firstValueFrom(runtime.restoreSavedAccounts());
      expect(pending.observed).toBe(true);

      await expect(
        firstValueFrom(runtime.switchActiveAccount('@settled:hs')),
      ).resolves.toEqual({ kind: 'ready', accountId: '@settled:hs' });
      expect(test.commitActiveAccount).toHaveBeenCalledWith('@settled:hs');
      // The rest of the background run still holds the other commands back.
      expect(runtime.deletionBlocker()).toBe('restoring-accounts');
      expect(runtime.restoringAccountIds()).toEqual(new Set(['@pending:hs']));

      pending.next({ kind: 'ready' });
      pending.complete();
      expect(runtime.restoringAccountIds()).toEqual(new Set());
    });

    it('refuses a switch to an Account still restoring', async () => {
      const { test, runtime } = backgroundSetup({ kind: 'ready' });
      await firstValueFrom(runtime.restoreSavedAccounts());

      await expect(
        firstValueFrom(runtime.switchActiveAccount('@pending:hs')),
      ).resolves.toEqual({
        kind: 'transition-in-progress',
        accountId: '@pending:hs',
        operation: 'restoring-accounts',
      });
      expect(test.prepareActiveAccount).not.toHaveBeenCalled();
    });

    it('hands a switch to a failed Account to the adapter, as after a full start', async () => {
      const { test, runtime } = backgroundSetup({
        kind: 'failed',
        failure: 'transient-network',
      });
      test.prepareActiveAccount.mockReturnValue(
        of({ kind: 'failed', failure: 'account-unavailable' }),
      );
      await firstValueFrom(runtime.restoreSavedAccounts());

      await expect(
        firstValueFrom(runtime.switchActiveAccount('@settled:hs')),
      ).resolves.toEqual({
        kind: 'failed',
        accountId: '@settled:hs',
        failure: 'account-unavailable',
      });
      expect(test.prepareActiveAccount).toHaveBeenCalledWith('@settled:hs');
    });
  });

  it('refuses a second start while inactive Accounts restore in the background', async () => {
    const inactive = new Subject<AdapterAccountRestoreOutcome>();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@inactive:hs'],
      },
      (accountId) =>
        accountId === '@active:hs' ? of({ kind: 'ready' }) : inactive,
    );
    const runtime = setup(test);
    await firstValueFrom(runtime.restoreSavedAccounts());

    await expect(
      firstValueFrom(runtime.restoreSavedAccounts()),
    ).resolves.toEqual({
      kind: 'transition-in-progress',
      operation: 'restoring-accounts',
      accounts: [],
    });
    expect(test.readSavedAccounts).toHaveBeenCalledOnce();
  });

  it('publishes the background restore as a signal and cancels it on destroy', async () => {
    const inactive = new Subject<AdapterAccountRestoreOutcome>();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@inactive:hs'],
      },
      (accountId) =>
        accountId === '@active:hs' ? of({ kind: 'ready' }) : inactive,
    );
    const runtime = setup(test);
    const restoring = computed(() => runtime.restoringInBackground());
    expect(restoring()).toBe(false);

    await firstValueFrom(runtime.restoreSavedAccounts());
    expect(restoring()).toBe(true);
    expect(inactive.observed).toBe(true);

    TestBed.resetTestingModule();

    expect(inactive.observed).toBe(false);
    expect(test.sweepNativeTokens).not.toHaveBeenCalled();
  });

  it('keeps an inactive transient failure distinct without blocking the Active Account', async () => {
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@offline:hs'],
      },
      (accountId) =>
        of(
          accountId === '@active:hs'
            ? { kind: 'ready' as const }
            : {
                kind: 'failed' as const,
                failure: 'transient-network' as const,
              },
        ),
    );

    const runtime = setup(test);
    await firstValueFrom(runtime.restoreSavedAccounts());

    const state = runtime.state();
    const result = state.phase === 'settled' ? state.result : null;
    expect(result?.kind).toBe('restored-with-inactive-failures');
    expect(result?.accounts[1]).toMatchObject({
      accountId: '@offline:hs',
      role: 'inactive',
      kind: 'failed',
      failure: 'transient-network',
    });
  });

  it('retries only one failed inactive Account and joins its duplicate recovery', async () => {
    const recovery = new Subject<AdapterAccountRestoreOutcome>();
    let inactiveAttempt = 0;
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@failed:hs', '@healthy:hs'],
      },
      (accountId) => {
        if (accountId === '@active:hs' || accountId === '@healthy:hs') {
          return of({ kind: 'ready' });
        }
        return inactiveAttempt++ === 0
          ? of({ kind: 'failed', failure: 'transient-network' })
          : recovery;
      },
    );
    const runtime = setup(test);
    await firstValueFrom(runtime.restoreSavedAccounts());

    const first = firstValueFrom(runtime.retryInactiveAccount('@failed:hs'));
    const duplicate = firstValueFrom(
      runtime.retryInactiveAccount('@failed:hs'),
    );

    expect(test.restoreAccount.mock.calls).toEqual([
      ['@active:hs', 'active'],
      ['@failed:hs', 'inactive'],
      ['@healthy:hs', 'inactive'],
      ['@failed:hs', 'inactive'],
    ]);
    recovery.next({ kind: 'ready' });
    recovery.complete();

    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      expect.objectContaining({ kind: 'ready', accountId: '@failed:hs' }),
      expect.objectContaining({ kind: 'ready', accountId: '@failed:hs' }),
    ]);
    expect(runtime.state()).toMatchObject({
      phase: 'settled',
      result: { kind: 'restored' },
    });
  });

  it('rejects recovery for a healthy or unknown inactive Account', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@active:hs',
      accountIds: ['@active:hs', '@healthy:hs'],
    });
    const runtime = setup(test);
    await firstValueFrom(runtime.restoreSavedAccounts());

    await expect(
      firstValueFrom(runtime.retryInactiveAccount('@healthy:hs')),
    ).resolves.toEqual({ kind: 'unavailable' });
    await expect(
      firstValueFrom(runtime.retryInactiveAccount('@unknown:hs')),
    ).resolves.toEqual({ kind: 'unavailable' });
    expect(test.restoreAccount).toHaveBeenCalledTimes(2);
  });

  it('settles independent inactive Account recoveries without serializing their scopes', async () => {
    const firstRecovery = new Subject<AdapterAccountRestoreOutcome>();
    const secondRecovery = new Subject<AdapterAccountRestoreOutcome>();
    const attempts = new Map<string, number>();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@first:hs', '@second:hs'],
      },
      (accountId) => {
        if (accountId === '@active:hs') return of({ kind: 'ready' });
        const attempt = attempts.get(accountId) ?? 0;
        attempts.set(accountId, attempt + 1);
        if (attempt === 0) {
          return of({ kind: 'failed', failure: 'transient-network' });
        }
        return accountId === '@first:hs' ? firstRecovery : secondRecovery;
      },
    );
    const runtime = setup(test);
    await firstValueFrom(runtime.restoreSavedAccounts());

    const first = firstValueFrom(runtime.retryInactiveAccount('@first:hs'));
    const second = firstValueFrom(runtime.retryInactiveAccount('@second:hs'));
    expect(firstRecovery.observed).toBe(true);
    expect(secondRecovery.observed).toBe(true);

    firstRecovery.next({ kind: 'ready' });
    firstRecovery.complete();
    await expect(first).resolves.toMatchObject({ kind: 'ready' });
    expect(runtime.state()).toMatchObject({
      phase: 'settled',
      result: { kind: 'restored-with-inactive-failures' },
    });

    secondRecovery.next({ kind: 'ready' });
    secondRecovery.complete();
    await expect(second).resolves.toMatchObject({ kind: 'ready' });
    expect(runtime.state()).toMatchObject({
      phase: 'settled',
      result: { kind: 'restored' },
    });
  });

  it.each([
    ['reauthentication-required', { kind: 'reauthentication-required' }],
    ['crypto-failure', { kind: 'failed', failure: 'crypto-failure' }],
    [
      'crypto-store-key-lost',
      { kind: 'failed', failure: 'crypto-store-key-lost' },
    ],
    [
      'secure-storage-unavailable',
      { kind: 'failed', failure: 'secure-storage-unavailable' },
    ],
    ['corrupt-local-state', { kind: 'failed', failure: 'corrupt-local-state' }],
  ] as const)(
    'reports an Active Account %s outcome without collapsing it into no-account',
    async (_name, outcome) => {
      const test = testAdapter(
        {
          kind: 'available',
          activeAccountId: '@active:hs',
          accountIds: ['@active:hs'],
        },
        () => of(outcome),
      );

      const result = await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(result.kind).toBe('active-account-unavailable');
      expect(result.accounts[0]).toMatchObject(outcome);
    },
  );

  it('distinguishes an empty registry from corrupt local state', async () => {
    const empty = await firstValueFrom(
      setup(
        testAdapter({
          kind: 'available',
          activeAccountId: null,
          accountIds: [],
        }),
      ).restoreSavedAccounts(),
    );
    TestBed.resetTestingModule();
    const corrupt = await firstValueFrom(
      setup(
        testAdapter({ kind: 'corrupt-local-state' }),
      ).restoreSavedAccounts(),
    );

    expect(empty.kind).toBe('no-accounts');
    expect(corrupt.kind).toBe('local-state-unavailable');
  });

  it('treats duplicate saved Accounts as corrupt state', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@same:hs',
      accountIds: ['@same:hs', '@same:hs'],
    });

    const result = await firstValueFrom(setup(test).restoreSavedAccounts());

    expect(result.kind).toBe('local-state-unavailable');
    expect(test.restoreAccount).not.toHaveBeenCalled();
  });

  // What a first sign-in leaves when it is cut short after saving its Account.
  describe.each([
    ['no Active Account', null],
    ['an Active Account that is not saved', '@gone:hs'],
  ])('when the saved state names %s', (_name, activeAccountId) => {
    const saved: SavedAccountsSnapshot = {
      kind: 'available',
      activeAccountId,
      accountIds: ['@first:hs', '@second:hs'],
    };

    it('starts with the first saved Account and remembers it', async () => {
      const test = testAdapter(saved);

      const result = await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(result).toMatchObject({
        kind: 'restored',
        activeAccountId: '@first:hs',
      });
      expect(test.restoreAccount).toHaveBeenCalledWith('@first:hs', 'active');
      expect(test.commitActiveAccount).toHaveBeenCalledExactlyOnceWith(
        '@first:hs',
      );
    });

    it('starts although it cannot be remembered', async () => {
      const test = testAdapter(saved);
      test.commitActiveAccount.mockReturnValue(
        throwError(() => new Error('disk full')),
      );

      await expect(
        firstValueFrom(setup(test).restoreSavedAccounts()),
      ).resolves.toMatchObject({ kind: 'restored' });
    });

    it('remembers nothing while that Account does not start', async () => {
      const test = testAdapter(saved, () =>
        of({ kind: 'failed', failure: 'transient-network' }),
      );

      const result = await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(result.kind).toBe('active-account-unavailable');
      expect(test.commitActiveAccount).not.toHaveBeenCalled();
    });
  });

  it('leaves a valid Active Account pointer alone', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: '@second:hs',
      accountIds: ['@first:hs', '@second:hs'],
    });

    await firstValueFrom(setup(test).restoreSavedAccounts());

    expect(test.restoreAccount).toHaveBeenCalledWith('@second:hs', 'active');
    expect(test.commitActiveAccount).not.toHaveBeenCalled();
  });

  describe('sweeping native tokens at the start', () => {
    const SNAPSHOT: SavedAccountsSnapshot = {
      kind: 'available',
      activeAccountId: '@me:hs',
      accountIds: ['@me:hs'],
    };

    it('a record left by an offline sign-out is swept at the next start', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: null,
        accountIds: [],
      });

      const result = await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(result.kind).toBe('no-accounts');
      expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
    });

    it('sweeps once the start has settled, and refuses a sign-in until it has', async () => {
      const restored = new Subject<AdapterAccountRestoreOutcome>();
      const test = testAdapter(SNAPSHOT, () => restored);
      const sweep = new Subject<void>();
      test.sweepNativeTokens.mockReturnValue(sweep);
      const service = setup(test);
      const settled = vi.fn();

      service.restoreSavedAccounts().subscribe(settled);
      expect(test.sweepNativeTokens).not.toHaveBeenCalled();
      restored.next({ kind: 'ready' });
      restored.complete();
      expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
      expect(settled).toHaveBeenCalledOnce();

      const signIn = await firstValueFrom(
        service.establishAuthenticatedAccount(grant(), activeIntent),
      );
      expect(signIn.kind).toBe('transition-in-progress');
      expect(test.establishAccount).not.toHaveBeenCalled();

      sweep.next();
      sweep.complete();
      await firstValueFrom(
        service.establishAuthenticatedAccount(grant(), activeIntent),
      );
      expect(test.establishAccount).toHaveBeenCalledOnce();
    });

    it('restoring twice sweeps once', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: null,
        accountIds: [],
      });
      const service = setup(test);

      await firstValueFrom(service.restoreSavedAccounts());
      await firstValueFrom(service.restoreSavedAccounts());

      expect(test.readSavedAccounts).toHaveBeenCalledTimes(2);
      expect(test.sweepNativeTokens).toHaveBeenCalledOnce();
    });

    it('a later restore sweeps nothing though the first one could not', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: null,
        accountIds: [],
      });
      test.readSavedAccounts.mockReturnValueOnce(
        of({ kind: 'corrupt-local-state' }),
      );
      const service = setup(test);

      await firstValueFrom(service.restoreSavedAccounts());
      await firstValueFrom(service.restoreSavedAccounts());

      expect(test.readSavedAccounts).toHaveBeenCalledTimes(2);
      expect(test.sweepNativeTokens).not.toHaveBeenCalled();
    });

    it('a failed registry read sweeps nothing', async () => {
      const test = testAdapter({ kind: 'corrupt-local-state' });

      await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(test.sweepNativeTokens).not.toHaveBeenCalled();
    });

    it('an inconsistent registry sweeps nothing', async () => {
      const test = testAdapter({
        kind: 'available',
        activeAccountId: '@me:hs',
        accountIds: ['@me:hs', '@me:hs'],
      });

      await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(test.sweepNativeTokens).not.toHaveBeenCalled();
    });

    it('a failed sweep leaves the restore as it was', async () => {
      const test = testAdapter(SNAPSHOT);
      test.sweepNativeTokens.mockReturnValue(
        throwError(() => new Error('refused')),
      );

      const result = await firstValueFrom(setup(test).restoreSavedAccounts());

      expect(result.kind).toBe('restored');
    });
  });

  it('gives a restore longer than one unanswered request takes', () => {
    expect(TestBed.inject(ACCOUNT_RESTORE_POLICY).timeoutMs).toBeGreaterThan(
      MATRIX_REQUEST_TIMEOUT_MS,
    );
  });

  it('bounds every Account with one terminal timeout outcome', async () => {
    vi.useFakeTimers();
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs'],
      },
      () => NEVER,
    );
    const pending = firstValueFrom(setup(test, 25).restoreSavedAccounts());

    await vi.advanceTimersByTimeAsync(25);
    const result = await pending;

    expect(result.kind).toBe('active-account-unavailable');
    expect(result.accounts).toHaveLength(1);
    expect(result.accounts[0]).toMatchObject({
      accountId: '@active:hs',
      kind: 'timed-out',
    });
  });

  it('cancels a pending Active Account restore before any inactive one starts', () => {
    let activeCancelled = false;
    const active = new Observable<AdapterAccountRestoreOutcome>(() => () => {
      activeCancelled = true;
    });
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs', '@pending:hs'],
      },
      (accountId) =>
        accountId === '@active:hs' ? active : of({ kind: 'ready' }),
    );
    const runtime = setup(test);

    const subscription = runtime.restoreSavedAccounts().subscribe();
    subscription.unsubscribe();

    expect(activeCancelled).toBe(true);
    expect(test.restoreAccount).toHaveBeenCalledOnce();
    expect(runtime.state()).toMatchObject({
      phase: 'cancelled',
      activeAccountId: '@active:hs',
      totalAccounts: 2,
      outcomes: [],
    });
    expect(runtime.deletionBlocker()).toBeNull();
  });

  it('retries after a terminal failure instead of replaying it', async () => {
    let attempt = 0;
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs'],
      },
      () =>
        of(
          attempt++ === 0
            ? {
                kind: 'failed' as const,
                failure: 'transient-network' as const,
              }
            : { kind: 'ready' as const },
        ),
    );
    const runtime = setup(test);

    const first = await firstValueFrom(runtime.restoreSavedAccounts());
    const second = await firstValueFrom(runtime.restoreSavedAccounts());

    expect(first.kind).toBe('active-account-unavailable');
    expect(second.kind).toBe('restored');
    expect(test.restoreAccount).toHaveBeenCalledTimes(2);
  });

  it('reports adapter defects separately from cancellation', async () => {
    const test = testAdapter(
      {
        kind: 'available',
        activeAccountId: '@active:hs',
        accountIds: ['@active:hs'],
      },
      () =>
        new Observable((subscriber) => subscriber.error(new Error('defect'))),
    );
    const runtime = setup(test);

    await expect(
      firstValueFrom(runtime.restoreSavedAccounts()),
    ).rejects.toThrow('defect');
    expect(runtime.state()).toMatchObject({
      phase: 'failed',
      activeAccountId: '@active:hs',
      totalAccounts: 1,
      outcomes: [],
    });
  });

  it('reports the server an Account is saved under when a sign-in through another one is refused', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(
      of({
        kind: 'failed',
        failure: 'homeserver-mismatch',
        storedBaseUrl: 'https://stored.example',
      }),
    );
    const runtime = setup(test);

    await expect(
      firstValueFrom(
        runtime.establishAuthenticatedAccount(grant(), activeIntent),
      ),
    ).resolves.toEqual({
      kind: 'failed',
      accountId: '@new:hs',
      placement: 'active',
      failure: 'homeserver-mismatch',
      storedBaseUrl: 'https://stored.example',
    });
  });

  it('publishes a new-device sign-in from the save, before its outcome reaches the caller', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(
      defer(() => {
        test.newDevices.next({ accountId: '@new:hs', deviceId: 'DEVICE' });
        return of({ kind: 'ready' });
      }),
    );
    const runtime = setup(test);
    const order: string[] = [];
    const published: NewDeviceEstablishment[] = [];
    const subscription = runtime.newDevices.subscribe((fact) => {
      order.push('new-device');
      published.push(fact);
    });

    const outcome = await firstValueFrom(
      runtime
        .establishAuthenticatedAccount(grant(), activeIntent)
        .pipe(tap(() => order.push('outcome'))),
    );
    subscription.unsubscribe();

    expect(published).toEqual([{ accountId: '@new:hs', deviceId: 'DEVICE' }]);
    expect(order).toEqual(['new-device', 'outcome']);
    expect(outcome).toEqual({
      kind: 'ready',
      accountId: '@new:hs',
      placement: 'active',
    });
  });

  it('publishes a saved new device whose establishment is cancelled before its outcome', () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(
      defer(() => {
        test.newDevices.next({ accountId: '@new:hs', deviceId: 'DEVICE' });
        return NEVER;
      }),
    );
    const runtime = setup(test);
    const published: NewDeviceEstablishment[] = [];
    const subscription = runtime.newDevices.subscribe((fact) =>
      published.push(fact),
    );

    runtime
      .establishAuthenticatedAccount(grant(), activeIntent)
      .subscribe()
      .unsubscribe();
    subscription.unsubscribe();

    expect(published).toEqual([{ accountId: '@new:hs', deviceId: 'DEVICE' }]);
  });

  it('publishes nothing for a device the account already used, or a failed sign-in', async () => {
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    const runtime = setup(test);
    const published: NewDeviceEstablishment[] = [];
    const subscription = runtime.newDevices.subscribe((fact) =>
      published.push(fact),
    );

    await firstValueFrom(
      runtime.establishAuthenticatedAccount(grant(), activeIntent),
    );
    test.establishAccount.mockReturnValue(
      of({ kind: 'failed', failure: 'local-state-unavailable' }),
    );
    await firstValueFrom(
      runtime.establishAuthenticatedAccount(grant('other'), activeIntent),
    );
    subscription.unsubscribe();

    expect(published).toEqual([]);
  });

  it('joins repeated identical Account establishment while it is in flight', async () => {
    const pending = new Subject<AdapterAccountEstablishmentOutcome>();
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(pending);
    const runtime = setup(test);
    const firstGrant = grant();
    const secondGrant = grant();

    const first = firstValueFrom(
      runtime.establishAuthenticatedAccount(firstGrant, activeIntent),
    );
    const second = firstValueFrom(
      runtime.establishAuthenticatedAccount(secondGrant, activeIntent),
    );

    expect(test.establishAccount).toHaveBeenCalledOnce();
    expect(runtime.state()).toEqual({
      phase: 'establishing',
      accountId: '@new:hs',
      placement: 'active',
    });
    pending.next({ kind: 'ready' });
    pending.complete();

    await expect(first).resolves.toEqual({
      kind: 'ready',
      accountId: '@new:hs',
      placement: 'active',
    });
    await expect(second).resolves.toEqual({
      kind: 'ready',
      accountId: '@new:hs',
      placement: 'active',
    });
    expect(runtime.state()).toEqual({
      phase: 'establishment-settled',
      outcome: {
        kind: 'ready',
        accountId: '@new:hs',
        placement: 'active',
      },
    });
  });

  it('returns transition-in-progress for a conflicting Account establishment', async () => {
    const pending = new Subject<AdapterAccountEstablishmentOutcome>();
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(pending);
    const runtime = setup(test);
    const first = runtime
      .establishAuthenticatedAccount(grant('first'), activeIntent)
      .subscribe();

    await expect(
      firstValueFrom(
        runtime.establishAuthenticatedAccount(grant('second'), activeIntent),
      ),
    ).resolves.toEqual({
      kind: 'transition-in-progress',
      accountId: '@new:hs',
      placement: 'active',
    });
    expect(test.establishAccount).toHaveBeenCalledOnce();

    first.unsubscribe();
  });

  it('does not race saved-Account restoration with establishment', async () => {
    const pending = new Subject<AdapterAccountEstablishmentOutcome>();
    const test = testAdapter({
      kind: 'available',
      activeAccountId: null,
      accountIds: [],
    });
    test.establishAccount.mockReturnValue(pending);
    const runtime = setup(test);
    const establishment = runtime
      .establishAuthenticatedAccount(grant(), activeIntent)
      .subscribe();

    const restore = await firstValueFrom(runtime.restoreSavedAccounts());

    expect(restore.kind).toBe('transition-in-progress');
    expect(test.readSavedAccounts).not.toHaveBeenCalled();
    establishment.unsubscribe();
  });

  it('prepares, commits, and acknowledges an Active Account switch', async () => {
    const test = switching();
    const runtime = setup(test);

    const result = await firstValueFrom(
      runtime.switchActiveAccount('@next:hs'),
    );

    expect(test.prepareActiveAccount).toHaveBeenCalledWith('@next:hs');
    expect(test.commitActiveAccount).toHaveBeenCalledWith('@next:hs');
    expect(result).toMatchObject({
      kind: 'ready',
      accountId: '@next:hs',
    });
    expect(runtime.activeAccountId()).toBe('@next:hs');
    expect(runtime.state()).toEqual({
      phase: 'switch-settled',
      outcome: result,
    });
  });

  it('joins an identical switch and rejects a conflicting rapid switch', async () => {
    const preparation = new Subject<AdapterAccountSwitchOutcome>();
    const test = switching();
    test.prepareActiveAccount.mockReturnValue(preparation);
    const runtime = setup(test);

    const first = firstValueFrom(runtime.switchActiveAccount('@next:hs'));
    const repeated = firstValueFrom(runtime.switchActiveAccount('@next:hs'));
    await expect(
      firstValueFrom(runtime.switchActiveAccount('@other:hs')),
    ).resolves.toEqual({
      kind: 'transition-in-progress',
      accountId: '@other:hs',
      operation: 'switching-account',
    });
    expect(test.prepareActiveAccount).toHaveBeenCalledOnce();

    preparation.next({ kind: 'ready' });
    preparation.complete();
    await expect(first).resolves.toMatchObject({ kind: 'ready' });
    await expect(repeated).resolves.toMatchObject({ kind: 'ready' });
    expect(test.commitActiveAccount).toHaveBeenCalledOnce();
  });

  it('cancels preparation without committing the Active Account', () => {
    const preparation = new Subject<AdapterAccountSwitchOutcome>();
    const test = switching();
    test.prepareActiveAccount.mockReturnValue(preparation);
    const runtime = setup(test);

    const subscription = runtime.switchActiveAccount('@next:hs').subscribe();
    subscription.unsubscribe();

    expect(test.commitActiveAccount).not.toHaveBeenCalled();
    expect(runtime.state()).toEqual({
      phase: 'switch-cancelled',
      accountId: '@next:hs',
    });
  });

  it('announces the exact boundary where adapter preparation hands off to commit', async () => {
    const preparation = new Subject<AdapterAccountSwitchOutcome>();
    const onCommitStarted = vi.fn();
    const test = switching();
    test.prepareActiveAccount.mockReturnValue(preparation);
    test.commitActiveAccount.mockImplementation((accountId: string) => {
      expect(onCommitStarted).toHaveBeenCalledOnce();
      return of<AdapterAccountSwitchOutcome>({ kind: 'ready' }).pipe(
        tap(() => test.activeAccountId.set(accountId)),
      );
    });
    const runtime = setup(test);

    const outcome = firstValueFrom(
      runtime.switchActiveAccount('@next:hs', {
        prepare: () => of(void 0),
        onCommitStarted,
      }),
    );
    expect(onCommitStarted).not.toHaveBeenCalled();

    preparation.next({ kind: 'ready' });
    preparation.complete();

    await expect(outcome).resolves.toMatchObject({ kind: 'ready' });
    expect(onCommitStarted).toHaveBeenCalledOnce();
  });

  it('finishes a committed switch after its caller unsubscribes', () => {
    const commit = new Subject<AdapterAccountSwitchOutcome>();
    const test = switching();
    test.commitActiveAccount.mockImplementation((accountId: string) =>
      commit.pipe(
        tap((outcome) => {
          if (outcome.kind === 'ready') test.activeAccountId.set(accountId);
        }),
      ),
    );
    const runtime = setup(test);

    const subscription = runtime.switchActiveAccount('@next:hs').subscribe();
    subscription.unsubscribe();
    commit.next({ kind: 'ready' });
    commit.complete();

    expect(runtime.activeAccountId()).toBe('@next:hs');
    expect(runtime.state()).toMatchObject({
      phase: 'switch-settled',
      outcome: { kind: 'ready', accountId: '@next:hs' },
    });
  });

  it('joins an identical switch after activation while readiness is pending', async () => {
    const barrier = new Subject<void>();
    let reconciliation = 0;
    const commit = new Subject<AdapterAccountSwitchOutcome>();
    const test = switching();
    test.commitActiveAccount.mockImplementation((accountId: string) =>
      commit.pipe(
        tap((outcome) => {
          if (outcome.kind === 'ready') test.activeAccountId.set(accountId);
        }),
      ),
    );
    const runtime = setup(test);
    TestBed.inject(ProjectionRuntime).activate({
      id: 'test.visible-projection',
      scope: { kind: 'active-account' },
      attach: () => undefined,
      reset: () => undefined,
      reconcile: () => (++reconciliation === 1 ? of(void 0) : barrier),
    });

    const first = firstValueFrom(runtime.switchActiveAccount('@next:hs'));
    commit.next({ kind: 'ready' });
    commit.complete();
    expect(runtime.activeAccountId()).toBe('@next:hs');
    let repeatedSettled = false;
    const repeated = firstValueFrom(
      runtime.switchActiveAccount('@next:hs'),
    ).then((outcome) => {
      repeatedSettled = true;
      return outcome;
    });

    await Promise.resolve();
    expect(repeatedSettled).toBe(false);
    expect(test.prepareActiveAccount).toHaveBeenCalledOnce();
    barrier.complete();

    await expect(first).resolves.toMatchObject({
      kind: 'ready',
    });
    await expect(repeated).resolves.toMatchObject({
      kind: 'ready',
    });
  });

  it('settles an unavailable target as a typed failure', async () => {
    const test = switching(['@old:hs']);
    test.prepareActiveAccount.mockReturnValue(
      of({ kind: 'failed', failure: 'account-unavailable' }),
    );
    const runtime = setup(test);

    await expect(
      firstValueFrom(runtime.switchActiveAccount('@missing:hs')),
    ).resolves.toEqual({
      kind: 'failed',
      accountId: '@missing:hs',
      failure: 'account-unavailable',
    });
    expect(test.commitActiveAccount).not.toHaveBeenCalled();
  });
});
