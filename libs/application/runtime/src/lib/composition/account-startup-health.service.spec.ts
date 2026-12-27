import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  type AccountLifecycleState,
  type AccountRestoreOutcome,
  AccountRuntimeService,
} from '@trinity/data-access/accounts';
import type { CapabilityRecovery } from '@trinity/runtime/projection';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { CapabilityHealthService } from '../capability-health.service';
import { AccountStartupHealthService } from './account-startup-health.service';

describe('AccountStartupHealthService', () => {
  it('reports an active Account that failed late, and its recovery restarts it', async () => {
    const late = new Subject<AccountRestoreOutcome>();
    const retry = vi.fn(() =>
      of({ accountId: '@me:hs', role: 'active', kind: 'ready' } as const),
    );
    TestBed.configureTestingModule({
      providers: [
        MockProvider(AccountRuntimeService, {
          inactiveRestoreOutcomes: late,
          retryInactiveAccount: retry,
        }),
        MockProvider(CapabilityHealthService),
      ],
    });
    const health = TestBed.inject(CapabilityHealthService);
    TestBed.inject(AccountStartupHealthService);

    late.next({
      accountId: '@me:hs',
      role: 'active',
      kind: 'failed',
      failure: 'crypto-failure',
    });

    expect(health.presentForAccount).toHaveBeenCalledWith(
      expect.anything(),
      '@me:hs',
    );
    const [fact, recovery] = vi.mocked(health.report).mock.calls[0] as [
      { code: string; condition: string },
      CapabilityRecovery,
    ];
    expect(fact).toMatchObject({
      code: 'account-restore-crypto-failure',
      condition: 'degraded',
    });
    await expect(firstValueFrom(recovery())).resolves.toEqual({
      kind: 'success',
    });
    expect(retry).toHaveBeenCalledWith('@me:hs');
  });

  it('does not report the Active Account from the start result, which startup handles', () => {
    TestBed.configureTestingModule({
      providers: [
        MockProvider(AccountRuntimeService, {
          inactiveRestoreOutcomes: new Subject<AccountRestoreOutcome>(),
        }),
        MockProvider(CapabilityHealthService),
      ],
    });
    TestBed.inject(AccountStartupHealthService).report([
      {
        accountId: '@me:hs',
        role: 'active',
        kind: 'failed',
        failure: 'crypto-failure',
      },
    ]);
    expect(
      TestBed.inject(CapabilityHealthService).report,
    ).not.toHaveBeenCalled();
  });

  describe('once a failed Account no longer needs attention', () => {
    const failed: AccountRestoreOutcome = {
      accountId: '@me:hs',
      role: 'inactive',
      kind: 'timed-out',
    };
    const ready = { ...failed, kind: 'ready' } as const;

    function failing() {
      const late = new Subject<AccountRestoreOutcome>();
      const lifecycle = signal<AccountLifecycleState>({ phase: 'idle' });
      TestBed.configureTestingModule({
        providers: [
          MockProvider(AccountRuntimeService, {
            inactiveRestoreOutcomes: late,
            lifecycle: lifecycle.asReadonly(),
          }),
        ],
      });
      const accounts = TestBed.inject(AccountStartupHealthService);
      const health = TestBed.inject(CapabilityHealthService);
      late.next(failed);
      expect(health.problems()).toHaveLength(1);
      return { accounts, health, late, lifecycle };
    }

    it('clears its problem when it becomes ready later', () => {
      const { health, late } = failing();

      late.next(ready);

      expect(health.problems()).toEqual([]);
    });

    it('clears its problem when a new start restores it', () => {
      const { accounts, health } = failing();

      accounts.report([{ ...ready, role: 'active' }]);

      expect(health.problems()).toEqual([]);
    });

    it('reports nothing for an Account that never failed', () => {
      const { health, late } = failing();

      late.next({ ...ready, accountId: '@other:hs' });

      expect(health.health()).toHaveLength(1);
    });

    it.each([
      {
        kind: 'ready',
        accountId: '@me:hs',
        activeAccountId: null,
        remainingAccountIds: [],
      },
      {
        kind: 'partial-cleanup',
        accountId: '@me:hs',
        activeAccountId: null,
        remainingAccountIds: [],
        issues: [],
      },
    ] as const)('clears its problem when it is removed ($kind)', (outcome) => {
      const { health, lifecycle } = failing();

      lifecycle.set({
        phase: 'settled',
        attempt: 1,
        operation: 'signing-out-account',
        outcome,
      });
      TestBed.tick();

      expect(health.problems()).toEqual([]);
      expect(health.recoveryNotice()).toBeNull();
      expect(health.health()[0].code).toBe('account-restore-account-removed');
    });
  });
});
