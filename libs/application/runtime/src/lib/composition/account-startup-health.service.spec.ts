import { TestBed } from '@angular/core/testing';
import {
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
});
