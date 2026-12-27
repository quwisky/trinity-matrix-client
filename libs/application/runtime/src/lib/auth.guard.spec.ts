import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RedirectCommand, Router, UrlTree } from '@angular/router';
import { MockProvider } from 'ng-mocks';
import { Observable, firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authGuard } from './auth.guard';
import {
  AccountRuntimeService,
  type AccountRestoreResult,
  type AccountRuntimeState,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';

function run(): Observable<boolean | RedirectCommand> {
  return TestBed.runInInjectionContext(
    () =>
      authGuard({} as never, {} as never) as Observable<
        boolean | RedirectCommand
      >,
  );
}

describe('authGuard', () => {
  const hasActiveAccount = signal(false);
  const activeRestartFailed = signal(false);
  const restarting = signal<ReadonlySet<string>>(new Set());
  const runtimeState = signal<AccountRuntimeState>({ phase: 'idle' });
  const reauthTargets = signal<readonly string[]>([]);
  let accounts: AccountRuntimeService;
  let router: Router;
  let loginTree: UrlTree;

  beforeEach(() => {
    loginTree = new UrlTree();
    TestBed.configureTestingModule({
      providers: [
        MockProvider(AccountRuntimeService, {
          hasActiveAccount: hasActiveAccount.asReadonly(),
          activeRestartFailed: activeRestartFailed.asReadonly(),
          state: runtimeState.asReadonly(),
        }),
        MockProvider(MatrixClientService, {
          reauthTargets: reauthTargets.asReadonly(),
          restarting: restarting.asReadonly(),
        }),
        MockProvider(Router),
      ],
    });
    accounts = TestBed.inject(AccountRuntimeService);
    router = TestBed.inject(Router);
    hasActiveAccount.set(false);
    activeRestartFailed.set(false);
    restarting.set(new Set());
    runtimeState.set({ phase: 'idle' });
    reauthTargets.set([]);
    vi.mocked(router.createUrlTree).mockReturnValue(loginTree);
  });

  // Reload, so a retried startup that already shows /login still ends its navigation.
  function expectLogin(redirect: boolean | RedirectCommand): void {
    expect(redirect).toBeInstanceOf(RedirectCommand);
    expect(redirect).toMatchObject({
      redirectTo: loginTree,
      navigationBehaviorOptions: { onSameUrlNavigation: 'reload' },
    });
  }

  it('allows navigation when an Active Account is already ready', async () => {
    hasActiveAccount.set(true);
    expect(await firstValueFrom(run())).toBe(true);
    expect(accounts.restoreSavedAccounts).not.toHaveBeenCalled();
  });

  it.each(['idle', 'restoring', 'failed', 'cancelled'] as const)(
    'waits while the saved accounts are %s, and never restores them itself',
    async (phase) => {
      runtimeState.set({
        phase,
        activeAccountId: null,
        totalAccounts: 1,
        outcomes: [],
      });
      const answers: (boolean | RedirectCommand)[] = [];
      run().subscribe((answer) => answers.push(answer));
      TestBed.tick();

      expect(answers).toEqual([]);
      expect(accounts.restoreSavedAccounts).not.toHaveBeenCalled();

      hasActiveAccount.set(true);
      runtimeState.set({ phase: 'settled', result: result('restored') });
      TestBed.tick();
      expect(answers).toEqual([true]);
    },
  );

  it('redirects to /login once a restore finds no accounts', async () => {
    const answer = firstValueFrom(run());
    runtimeState.set({ phase: 'settled', result: result('no-accounts') });
    TestBed.tick();
    expectLogin(await answer);
  });

  describe('with a signed-out OAuth account', () => {
    function expectPrefilledReauth(): void {
      expect(router.createUrlTree).toHaveBeenCalledExactlyOnceWith(['/login'], {
        queryParams: { reauth: '@first:hs' },
      });
    }

    it('redirects to the prefilled re-auth once settled', async () => {
      reauthTargets.set(['@first:hs', '@second:hs']);
      runtimeState.set({ phase: 'settled', result: result('no-accounts') });

      expectLogin(await firstValueFrom(run()));
      expectPrefilledReauth();
    });

    it('redirects to the prefilled re-auth after a restore', async () => {
      const answer = firstValueFrom(run());
      // Marked by the restore itself, so it must be read once the restore has finished.
      reauthTargets.set(['@first:hs']);
      runtimeState.set({ phase: 'settled', result: result('no-accounts') });
      TestBed.tick();

      expectLogin(await answer);
      expectPrefilledReauth();
    });
  });

  it.each([
    ['restarts', () => restarting.set(new Set(['@me:hs']))],
    ['failed to restart', () => activeRestartFailed.set(true)],
  ])('stays in the app while the Active Account %s', async (_, arrange) => {
    runtimeState.set({ phase: 'settled', result: result('restored') });
    arrange();

    expect(await firstValueFrom(run())).toBe(true);
  });

  it('redirects to the blank login with no target', async () => {
    runtimeState.set({ phase: 'settled', result: result('no-accounts') });

    await firstValueFrom(run());

    expect(router.createUrlTree).toHaveBeenCalledExactlyOnceWith(['/login']);
  });

  it('does not repeat a settled Application Runtime restoration', async () => {
    runtimeState.set({ phase: 'settled', result: result('no-accounts') });

    expectLogin(await firstValueFrom(run()));
    expect(accounts.restoreSavedAccounts).not.toHaveBeenCalled();
  });
});

function result(kind: 'restored' | 'no-accounts'): AccountRestoreResult {
  return kind === 'restored'
    ? {
        kind,
        activeAccountId: '@me:hs',
        accounts: [
          {
            kind: 'ready',
            accountId: '@me:hs',
            role: 'active',
          },
        ],
      }
    : { kind, accounts: [] };
}
