import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  AccountRuntimeService,
  type AccountRestoreOutcome,
} from '@trinity/data-access/accounts';
import type {
  CapabilityContext,
  CapabilityHealthFact,
  CapabilityRecoveryOutcome,
} from '@trinity/runtime/projection';
import { Observable, catchError, defaultIfEmpty, map, of, take } from 'rxjs';
import { CapabilityHealthService } from '../capability-health.service';

/** Keeps concrete Account identity inside composition while publishing opaque health scopes. */
@Injectable({ providedIn: 'root' })
export class AccountStartupHealthService {
  private readonly accounts = inject(AccountRuntimeService);
  private readonly health = inject(CapabilityHealthService);
  private readonly contexts = new Map<string, CapabilityContext>();
  // Version stamped into CapabilityHealthFact.generation and compared by recover(); not a latest-wins guard.
  private readonly generations = new Map<string, number>();
  /** The Accounts whose problem is shown until they are ready or removed. */
  private readonly failing = new Set<string>();

  constructor() {
    // Inactive Accounts restore after the start settles, so their failures arrive late; so
    // does an active one whose native crypto was lost.
    this.accounts.inactiveRestoreOutcomes
      .pipe(takeUntilDestroyed())
      .subscribe((outcome) => this.reportChange(outcome));
    toObservable(this.accounts.lifecycle)
      .pipe(takeUntilDestroyed())
      .subscribe((state) => {
        if (
          state.phase === 'settled' &&
          'accountId' in state.outcome &&
          (state.outcome.kind === 'ready' ||
            state.outcome.kind === 'partial-cleanup')
        ) {
          this.clearRemoved(state.outcome.accountId);
        }
      });
  }

  report(outcomes: readonly AccountRestoreOutcome[]): void {
    for (const outcome of outcomes) {
      // Startup itself handles an active one that failed.
      if (outcome.role === 'inactive' || outcome.kind === 'ready') {
        this.reportChange(outcome);
      }
    }
  }

  /** An Account that works is worth a report only when it clears a problem shown before. */
  private reportChange(outcome: AccountRestoreOutcome): void {
    if (outcome.kind !== 'ready' || this.failing.has(outcome.accountId)) {
      this.reportOne(outcome);
    }
  }

  private reportOne(outcome: AccountRestoreOutcome): void {
    const accountId = outcome.accountId;
    const { context, generation } = this.nextReport(accountId);
    const available = outcome.kind === 'ready';
    if (available) this.failing.delete(accountId);
    else this.failing.add(accountId);
    const fact = {
      capability: 'accounts',
      operation: 'restore',
      context,
      generation,
      demanded: true,
      preparation: available ? 'acknowledged' : 'failed',
      ownership: 'retained',
      condition: available ? 'available' : 'degraded',
      code: available ? 'account-restore-ready' : restoreCode(outcome),
    } satisfies CapabilityHealthFact;
    this.health.report(fact, () => this.recover(accountId, generation));
  }

  private clearRemoved(accountId: string): void {
    if (!this.failing.delete(accountId)) return;
    const fact = {
      capability: 'accounts',
      operation: 'restore',
      ...this.nextReport(accountId),
      demanded: false,
      preparation: 'failed',
      ownership: 'released',
      condition: 'not-applicable',
      code: 'account-restore-account-removed',
    } satisfies CapabilityHealthFact;
    this.health.report(fact, () => of({ kind: 'unavailable' }));
  }

  private nextReport(accountId: string): {
    readonly context: CapabilityContext;
    readonly generation: number;
  } {
    const context = this.contexts.get(accountId) ?? Symbol('account-health');
    this.contexts.set(accountId, context);
    this.health.presentForAccount(context, accountId);
    const generation = (this.generations.get(accountId) ?? 0) + 1;
    this.generations.set(accountId, generation);
    return { context, generation };
  }

  private recover(
    accountId: string,
    generation: number,
  ): Observable<CapabilityRecoveryOutcome> {
    return this.accounts.retryInactiveAccount(accountId).pipe(
      take(1),
      defaultIfEmpty({ kind: 'unavailable' } as const),
      map((outcome): CapabilityRecoveryOutcome => {
        if (this.generations.get(accountId) !== generation) {
          return { kind: 'transition-in-progress' };
        }
        if (
          outcome.kind === 'unavailable' ||
          outcome.kind === 'transition-in-progress'
        ) {
          return outcome;
        }
        this.reportOne(outcome);
        return outcome.kind === 'ready'
          ? { kind: 'success' }
          : { kind: 'failure' };
      }),
      catchError(() => of({ kind: 'failure' } as const)),
    );
  }
}

function restoreCode(outcome: AccountRestoreOutcome): string {
  switch (outcome.kind) {
    case 'ready':
      return 'account-restore-ready';
    case 'reauthentication-required':
      return 'account-reauthentication-required';
    case 'timed-out':
      return 'account-restoration-timeout';
    case 'failed':
      return `account-restore-${outcome.failure}`;
  }
}
