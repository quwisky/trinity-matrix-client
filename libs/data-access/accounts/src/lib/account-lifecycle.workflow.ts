import { Injectable, inject, signal } from '@angular/core';
import {
  Observable,
  ReplaySubject,
  Subscription,
  defer,
  map,
  of,
  race,
  take,
  timer,
} from 'rxjs';
import { ACCOUNT_RUNTIME_ADAPTER } from './account-runtime.adapter';
import { accountUnavailable } from './account-sign-out-outcome';
import type {
  AccountLifecycleOperation,
  AccountLifecycleState,
  AccountRuntimeOperation,
  AccountSignOutOutcome,
  InstallationResetOutcome,
} from './account-runtime.models';

type BlockingOperation = Exclude<
  AccountRuntimeOperation,
  AccountLifecycleOperation
>;

type LifecycleOutcome = AccountSignOutOutcome | InstallationResetOutcome;

interface OwnedLifecycleBase {
  readonly id: number;
  readonly updates: ReplaySubject<LifecycleOutcome>;
  readonly owner: Subscription;
  latest: LifecycleOutcome | null;
  settled: boolean;
}

type InFlightLifecycle =
  | (OwnedLifecycleBase & {
      readonly kind: 'sign-out';
      readonly accountId: string;
    })
  | (OwnedLifecycleBase & {
      readonly kind: 'delete';
      readonly accountId: string;
    })
  | (OwnedLifecycleBase & {
      readonly kind: 'reset';
    });

/** Finite caller observation; the accepted destructive attempt remains session-owned. */
const ACCOUNT_LIFECYCLE_OBSERVATION_BUDGET_MS = 10_000;

/** Serializes destructive Account lifecycle commands and joins identical attempts. */
@Injectable({ providedIn: 'root' })
export class AccountLifecycleWorkflow {
  private readonly adapter = inject(ACCOUNT_RUNTIME_ADAPTER);
  private readonly lifecycleState = signal<AccountLifecycleState>({
    phase: 'idle',
  });
  private readonly busyState = signal(false);
  private attempt: InFlightLifecycle | null = null;
  private nextAttempt = 0;
  private readonly signOutSettlements = new Map<
    string,
    Extract<AccountSignOutOutcome, { readonly kind: 'partial-cleanup' }>
  >();
  private resetSettlement: Extract<
    InstallationResetOutcome,
    { readonly kind: 'ready' | 'partial-cleanup' }
  > | null = null;

  readonly state = this.lifecycleState.asReadonly();
  /** Whether a sign-out or an installation reset is under way, from its start until it settles. */
  readonly busy = this.busyState.asReadonly();

  get operation(): AccountLifecycleOperation | null {
    return this.attempt ? operationOf(this.attempt) : null;
  }

  signOut(
    accountId: string,
    blocking: BlockingOperation | null,
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      if (blocking) return of(this.signOutTransition(accountId, blocking));
      if (this.attempt) {
        return this.attempt.kind === 'sign-out' &&
          this.attempt.accountId === accountId
          ? this.observe<AccountSignOutOutcome>(this.attempt)
          : of(this.signOutTransition(accountId, this.operation!));
      }
      const residue = this.signOutSettlements.get(accountId);
      const attempt = this.startSignOut(accountId, () =>
        residue
          ? this.adapter.retrySignOutCleanup(accountId, residue.issues)
          : this.adapter.signOutAccount(accountId),
      );
      return this.observe<AccountSignOutOutcome>(attempt);
    });
  }

  /** Run only what a settled removal left over; never removes an account signed in since. */
  retrySignOut(
    accountId: string,
    blocking: BlockingOperation | null,
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      const operation = blocking ?? this.operation;
      if (operation) return of(this.signOutTransition(accountId, operation));
      const residue = this.signOutSettlements.get(accountId);
      if (!residue) return of(accountUnavailable(accountId));
      const attempt = this.startSignOut(accountId, () =>
        this.adapter.retrySignOutLeftovers(accountId, residue.issues),
      );
      return this.observe<AccountSignOutOutcome>(attempt);
    });
  }

  /** Local removal of an account its homeserver deleted; joins a removal already under way. */
  removeDeleted(
    accountId: string,
    blocking: BlockingOperation | null,
  ): Observable<AccountSignOutOutcome> {
    return defer(() => {
      if (blocking) return of(this.signOutTransition(accountId, blocking));
      if (this.attempt) {
        return this.attempt.kind === 'delete' &&
          this.attempt.accountId === accountId
          ? this.observe<AccountSignOutOutcome>(this.attempt)
          : of(this.signOutTransition(accountId, this.operation!));
      }
      const attempt = {
        id: ++this.nextAttempt,
        kind: 'delete' as const,
        accountId,
        updates: new ReplaySubject<LifecycleOutcome>(1),
        owner: new Subscription(),
        latest: null,
        settled: false,
      };
      this.attempt = attempt;
      this.busyState.set(true);
      this.own(
        attempt,
        defer(() => this.adapter.removeDeletedAccount(accountId)),
      );
      return this.observe<AccountSignOutOutcome>(attempt);
    });
  }

  reset(
    blocking: BlockingOperation | null,
  ): Observable<InstallationResetOutcome> {
    return defer(() => {
      if (blocking) {
        return of({
          kind: 'transition-in-progress' as const,
          operation: blocking,
        });
      }
      if (this.attempt) {
        return this.attempt.kind === 'reset'
          ? this.observe<InstallationResetOutcome>(this.attempt)
          : of({
              kind: 'transition-in-progress' as const,
              operation: this.operation!,
            });
      }
      if (this.resetSettlement?.kind === 'ready') {
        return of(this.resetSettlement);
      }
      const attempt = this.startReset();
      return this.observe<InstallationResetOutcome>(attempt);
    });
  }

  /** An account saved after a reset is not covered by that reset's result or its residue. */
  forgetResetSettlement(): void {
    this.resetSettlement = null;
  }

  private startSignOut(
    accountId: string,
    run: () => Observable<AccountSignOutOutcome>,
  ): Extract<InFlightLifecycle, { readonly kind: 'sign-out' }> {
    const attempt = {
      id: ++this.nextAttempt,
      kind: 'sign-out' as const,
      accountId,
      updates: new ReplaySubject<LifecycleOutcome>(1),
      owner: new Subscription(),
      latest: null,
      settled: false,
    };
    this.attempt = attempt;
    this.busyState.set(true);
    this.own(attempt, defer(run));
    return attempt;
  }

  private startReset(): Extract<InFlightLifecycle, { readonly kind: 'reset' }> {
    const attempt = {
      id: ++this.nextAttempt,
      kind: 'reset' as const,
      updates: new ReplaySubject<LifecycleOutcome>(1),
      owner: new Subscription(),
      latest: null,
      settled: false,
    };
    this.attempt = attempt;
    this.busyState.set(true);
    this.own(
      attempt,
      defer(() =>
        this.resetSettlement?.kind === 'partial-cleanup'
          ? this.adapter.retryInstallationCleanup(this.resetSettlement.issues)
          : this.adapter.resetInstallation(),
      ),
    );
    return attempt;
  }

  private own<TOutcome extends LifecycleOutcome>(
    attempt: InFlightLifecycle,
    source: Observable<TOutcome>,
  ): void {
    attempt.owner.add(
      source.subscribe({
        next: (outcome) => this.accept(attempt, outcome),
        error: () => {
          this.accept(attempt, this.faultOutcome(attempt));
          this.release(attempt);
        },
        complete: () => {
          if (!attempt.settled) {
            this.accept(attempt, this.faultOutcome(attempt));
          }
          this.release(attempt);
        },
      }),
    );
  }

  private accept(attempt: InFlightLifecycle, outcome: LifecycleOutcome): void {
    if (attempt.settled) return;
    attempt.latest = outcome;
    const operation = operationOf(attempt);
    this.lifecycleState.set({
      phase: outcome.kind === 'uncertain-cleanup' ? 'running' : 'settled',
      attempt: attempt.id,
      operation,
      outcome,
    });
    attempt.updates.next(outcome);
    if (outcome.kind === 'uncertain-cleanup') return;
    attempt.settled = true;
    if (this.attempt === attempt) this.busyState.set(false);
    if (attempt.kind === 'reset') {
      if (outcome.kind === 'ready' || outcome.kind === 'partial-cleanup') {
        this.resetSettlement = outcome;
      }
    } else if (attempt.kind === 'delete') {
      this.signOutSettlements.delete(attempt.accountId);
    } else if (outcome.kind === 'ready') {
      this.signOutSettlements.delete(attempt.accountId);
    } else if (outcome.kind === 'partial-cleanup') {
      this.signOutSettlements.set(
        attempt.accountId,
        outcome as Extract<
          AccountSignOutOutcome,
          { readonly kind: 'partial-cleanup' }
        >,
      );
    }
    attempt.updates.complete();
  }

  private faultOutcome(attempt: InFlightLifecycle): LifecycleOutcome {
    return attempt.kind !== 'reset'
      ? {
          kind: 'failed',
          accountId: attempt.accountId,
          failure: 'local-state-unavailable',
          recovery: 'retry-sign-out',
        }
      : {
          kind: 'partial-cleanup',
          issues: [
            {
              scope: 'account-registry',
              recovery: 'retry-installation-reset',
            },
          ],
        };
  }

  private observe<TOutcome extends LifecycleOutcome>(
    attempt: InFlightLifecycle,
  ): Observable<TOutcome> {
    return race(
      attempt.updates,
      timer(ACCOUNT_LIFECYCLE_OBSERVATION_BUDGET_MS).pipe(
        map(
          () => (attempt.latest ?? this.uncertainFallback(attempt)) as TOutcome,
        ),
      ),
    ).pipe(
      take(1),
      map((outcome) => outcome as TOutcome),
    );
  }

  private uncertainFallback(attempt: InFlightLifecycle): LifecycleOutcome {
    const pending = [
      {
        scope: 'account-registry' as const,
        recovery:
          attempt.kind !== 'reset'
            ? ('retry-sign-out' as const)
            : ('retry-installation-reset' as const),
      },
    ];
    return attempt.kind !== 'reset'
      ? {
          kind: 'uncertain-cleanup',
          accountId: attempt.accountId,
          issues: [],
          pending,
        }
      : { kind: 'uncertain-cleanup', issues: [], pending };
  }

  private release(attempt: OwnedLifecycleBase): void {
    if (this.attempt !== attempt) return;
    this.attempt = null;
    this.busyState.set(false);
    attempt.owner.unsubscribe();
  }

  private signOutTransition(
    accountId: string,
    operation: AccountRuntimeOperation,
  ): AccountSignOutOutcome {
    return { kind: 'transition-in-progress', accountId, operation };
  }
}

function operationOf(attempt: InFlightLifecycle): AccountLifecycleOperation {
  switch (attempt.kind) {
    case 'sign-out':
      return 'signing-out-account';
    case 'delete':
      return 'deleting-account';
    case 'reset':
      return 'resetting-installation';
  }
}
