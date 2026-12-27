import { Injectable, inject, signal } from '@angular/core';
import {
  Observable,
  ReplaySubject,
  Subject,
  concat,
  connect,
  catchError,
  timeout,
  defer,
  defaultIfEmpty,
  finalize,
  ignoreElements,
  map,
  merge,
  of,
  raceWith,
  switchMap,
  take,
  takeUntil,
  tap,
  throwError,
} from 'rxjs';
import { CapabilityHealthService } from './capability-health.service';
import { APPLICATION_RUNTIME_ADAPTER } from './application-runtime.adapter';
import { APPLICATION_STARTUP_WATCHDOG_BUDGET_MS } from './application-startup.policy';
import {
  recoveryStartIndex,
  settlementsBefore,
  stageSettlements,
  withDependencySkips,
} from './application-startup-settlements';
import { ApplicationSessionStartupWorkflow } from './application-session-startup.workflow';
import { startupFailureOutcome } from './application-startup-failure';
import { ApplicationStartupStageWorkflow } from './application-startup-stage.workflow';
import {
  APPLICATION_STARTUP_STAGES,
  APPLICATION_STARTUP_STALLED_CODE,
  SESSION_LOCK_UNAVAILABLE_CODE,
  type ApplicationRecoveryOutcome,
  type ApplicationRuntimeState,
  type ApplicationStartOutcome,
  type ApplicationStartupRecovery,
  type ApplicationStartupStage,
  type ApplicationStartupStageOutcome,
  type ApplicationStartupProducerSettlement,
  type ApplicationStopOutcome,
} from './application-runtime.models';

/** Allows Account Runtime's ten-second destructive observation to report first. */
const APPLICATION_RECOVERY_OBSERVATION_BUDGET_MS = 11_000;

/** The ways out of an attempt still starting: try again, or remove its account. */
const STALLED_RECOVERIES: readonly ApplicationStartupRecovery[] = [
  'retry-startup',
  'reauthenticate',
];

class ApplicationRuntimeAlreadyRunningError extends Error {
  constructor() {
    super('Application Runtime already has an active owner.');
  }
}

@Injectable({ providedIn: 'root' })
export class ApplicationRuntimeService {
  private readonly adapter = inject(APPLICATION_RUNTIME_ADAPTER);
  private readonly health = inject(CapabilityHealthService);
  private readonly sessionStartup = inject(ApplicationSessionStartupWorkflow);
  private readonly stageWorkflow = inject(ApplicationStartupStageWorkflow);
  private readonly runtimeState = signal<ApplicationRuntimeState>({
    phase: 'stopped',
  });
  private readonly retries = new Subject<ApplicationStartupRecovery>();
  private readonly stalls = new Subject<ApplicationStartupRecovery>();
  private activeStop: Subject<void> | null = null;
  private attempt = 0;

  readonly state = this.runtimeState.asReadonly();

  /**
   * The application lifetime. The subscriber owns startup, every session-long stream,
   * and teardown; unsubscribing is equivalent to an explicit stop.
   */
  run(): Observable<ApplicationStartOutcome> {
    return defer(() => {
      if (this.activeStop) {
        throw new ApplicationRuntimeAlreadyRunningError();
      }
      this.health.reset();
      const stop = new Subject<void>();
      this.activeStop = stop;
      return this.runOwnedSession().pipe(
        takeUntil(stop),
        tap({
          finalize: () => {
            stop.complete();
            if (this.activeStop === stop) this.activeStop = null;
            this.health.reset();
            this.runtimeState.set({ phase: 'stopped' });
          },
        }),
      );
    });
  }

  private runOwnedSession(): Observable<ApplicationStartOutcome> {
    return defer(() => {
      const preferenceLifetimeStart = new ReplaySubject<void>(1);
      let preferenceFailed = false;
      return merge(
        preferenceLifetimeStart.pipe(
          take(1),
          switchMap(() => this.adapter.runPreferenceLifetime()),
          tap({
            error: () => {
              preferenceFailed = true;
            },
          }),
          ignoreElements(),
        ),
        this.attemptUntilReady(
          () => {
            preferenceLifetimeStart.next();
            preferenceLifetimeStart.complete();
            // A synchronous source fault closes the merged owner during this callback.
            // Do not advance startup and overwrite its classified blocker afterward.
            if (preferenceFailed)
              throw new Error('Preference lifetime failed.');
          },
          0,
          [],
        ),
      ).pipe(
        finalize(() => preferenceLifetimeStart.complete()),
        catchError(() =>
          concat(
            of(this.unknownFailure(this.attempt)),
            this.retries.pipe(
              take(1),
              switchMap(() => this.runOwnedSession()),
            ),
          ),
        ),
      );
    });
  }

  /**
   * Run the blocked failure's recovery, or `choice` when it is that recovery or the declared
   * secondary one. Any other choice is refused: a caller cannot invent a recovery.
   *
   * While an attempt is still starting, a retry or account removal first ends it as the
   * watchdog would, so recovery runs through the same blocked path and never beside it.
   */
  recover(
    choice?: ApplicationStartupRecovery,
  ): Observable<ApplicationRecoveryOutcome> {
    return defer(() => {
      const stalledChoice = choice ?? 'retry-startup';
      if (
        this.runtimeState().phase === 'starting' &&
        STALLED_RECOVERIES.includes(stalledChoice)
      ) {
        this.stalls.next(stalledChoice);
      }
      const state = this.runtimeState();
      if (state.phase !== 'blocked') {
        return of({ kind: 'unavailable', reason: 'not-blocked' } as const);
      }
      const recovery = choice ?? state.failure.recovery;
      if (
        recovery !== state.failure.recovery &&
        recovery !== state.failure.secondaryRecovery
      ) {
        return of({ kind: 'unavailable', reason: 'recovery-failed' } as const);
      }
      const owner = this.activeStop;
      return defer(() => this.adapter.recover(recovery)).pipe(
        timeout(APPLICATION_RECOVERY_OBSERVATION_BUDGET_MS),
        catchError(() =>
          of({ kind: 'unavailable', reason: 'recovery-failed' } as const),
        ),
        take(1),
        defaultIfEmpty({
          kind: 'unavailable',
          reason: 'recovery-failed',
        } as const),
        map((outcome): ApplicationRecoveryOutcome => {
          if (outcome.kind === 'unavailable') return outcome;
          const current = this.runtimeState();
          if (
            owner !== this.activeStop ||
            current.phase !== 'blocked' ||
            current.attempt !== state.attempt
          ) {
            return { kind: 'unavailable', reason: 'transition-in-progress' };
          }
          this.retries.next(recovery);
          return { kind: 'accepted' };
        }),
      );
    });
  }

  /** The account the `reauthenticate` recovery would remove now, if there is one. */
  accountToRemove(): string | null {
    return this.adapter.accountToRemove();
  }

  stop(): Observable<ApplicationStopOutcome> {
    return defer(() => {
      const stop = this.activeStop;
      if (!stop) return of({ kind: 'already-stopped' } as const);
      this.runtimeState.set({ phase: 'stopping', attempt: this.attempt });
      stop.next();
      return of({ kind: 'stopped' } as const);
    });
  }

  private attemptUntilReady(
    onPreferencesHydrated: () => void,
    startIndex: number,
    settlements: readonly ApplicationStartupProducerSettlement[],
    resumedAttempt?: number,
  ): Observable<ApplicationStartOutcome> {
    return this.runAttempt(
      onPreferencesHydrated,
      startIndex,
      settlements,
      resumedAttempt,
    ).pipe(
      switchMap((outcome) => {
        switch (outcome.kind) {
          case 'ready':
            return of(outcome);
          case 'waiting':
            // Not an attempt in progress: this tab waits for another tab, outside the
            // watchdog, and resumes at the session lock, which then finds the lock held.
            return concat(
              of(outcome),
              this.stageWorkflow.sessionLockGranted().pipe(
                switchMap(() =>
                  this.attemptUntilReady(
                    onPreferencesHydrated,
                    APPLICATION_STARTUP_STAGES.indexOf('session-lock'),
                    outcome.settlements,
                    // Waiting is not a retry: the attempt that waited goes on.
                    outcome.attempt,
                  ),
                ),
              ),
            );
          case 'blocked':
            return concat(
              of(outcome),
              this.retries.pipe(
                take(1),
                switchMap((recovery) => {
                  const resumeIndex = Math.min(
                    recoveryStartIndex(outcome.failure.stage),
                    // A removed account's session and workspace must not carry over.
                    recovery === 'reauthenticate'
                      ? APPLICATION_STARTUP_STAGES.indexOf(
                          'account-restoration',
                        )
                      : Infinity,
                  );
                  return this.attemptUntilReady(
                    onPreferencesHydrated,
                    resumeIndex,
                    settlementsBefore(resumeIndex, outcome.settlements),
                  );
                }),
              ),
            );
          default: {
            const unhandled: never = outcome;
            void unhandled;
            return throwError(
              () => new Error('Unknown Application Runtime start outcome.'),
            );
          }
        }
      }),
    );
  }

  private runAttempt(
    onPreferencesHydrated: () => void,
    startIndex: number,
    settlements: readonly ApplicationStartupProducerSettlement[],
    resumedAttempt?: number,
  ): Observable<ApplicationStartOutcome> {
    return defer(() => {
      const attempt = resumedAttempt ?? ++this.attempt;
      return defer(() =>
        this.runStage(attempt, startIndex, settlements, onPreferencesHydrated),
      ).pipe(
        timeout({
          first: APPLICATION_STARTUP_WATCHDOG_BUDGET_MS,
          with: () => of(this.watchdogFailure(attempt)),
        }),
        raceWith(
          this.stalls.pipe(
            take(1),
            map((recovery) => this.stalledFailure(attempt, recovery)),
          ),
        ),
        catchError(() => of(this.unknownFailure(attempt))),
      );
    });
  }

  private watchdogFailure(attempt: number): ApplicationStartOutcome {
    return this.publishFailure(
      startupFailureOutcome(
        attempt,
        this.runtimeState(),
        'application-startup-watchdog-expired',
      ),
    );
  }

  private stalledFailure(
    attempt: number,
    recovery: ApplicationStartupRecovery,
  ): ApplicationStartOutcome {
    const outcome = startupFailureOutcome(
      attempt,
      this.runtimeState(),
      APPLICATION_STARTUP_STALLED_CODE,
    );
    return this.publishFailure(
      recovery === 'reauthenticate'
        ? {
            ...outcome,
            failure: { ...outcome.failure, secondaryRecovery: recovery },
          }
        : outcome,
    );
  }

  private unknownFailure(attempt: number): ApplicationStartOutcome {
    return this.publishFailure(
      startupFailureOutcome(
        attempt,
        this.runtimeState(),
        'application-adapter-failed',
      ),
    );
  }

  private publishFailure(
    outcome: Extract<ApplicationStartOutcome, { readonly kind: 'blocked' }>,
  ): ApplicationStartOutcome {
    this.runtimeState.set({
      phase: 'blocked',
      attempt: outcome.attempt,
      failure: outcome.failure,
      settlements: outcome.settlements,
    });
    return outcome;
  }

  private runStage(
    attempt: number,
    index: number,
    settlements: readonly ApplicationStartupProducerSettlement[],
    onPreferencesHydrated: () => void,
  ): Observable<ApplicationStartOutcome> {
    const stage = APPLICATION_STARTUP_STAGES[index];
    if (!stage) {
      const outcome = {
        kind: 'ready',
        attempt,
        settlements,
      } as const;
      this.runtimeState.set({ phase: 'ready', attempt, settlements });
      return of(outcome);
    }
    this.runtimeState.set({
      phase: 'starting',
      attempt,
      stage,
      settlements,
    });
    if (stage === 'session-lock') {
      return this.runSessionLockStage(
        attempt,
        index,
        settlements,
        onPreferencesHydrated,
      );
    }
    if (stage === 'session-capabilities') {
      return this.runSessionStage(
        attempt,
        index,
        stage,
        settlements,
        onPreferencesHydrated,
      );
    }
    return this.stageWorkflow
      .run(stage)
      .pipe(
        switchMap((outcome) =>
          this.advanceStage(
            attempt,
            index,
            stage,
            settlements,
            outcome,
            onPreferencesHydrated,
          ),
        ),
      );
  }

  private runSessionLockStage(
    attempt: number,
    index: number,
    settlements: readonly ApplicationStartupProducerSettlement[],
    onPreferencesHydrated: () => void,
  ): Observable<ApplicationStartOutcome> {
    return this.stageWorkflow.sessionLock().pipe(
      switchMap((lock) => {
        switch (lock.kind) {
          case 'held':
            return this.advanceStage(
              attempt,
              index,
              'session-lock',
              settlements,
              { kind: 'ready' },
              onPreferencesHydrated,
            );
          case 'unavailable':
            // Never start without the lock. The root shows the
            // secure-connection notice for this code instead of the recovery page.
            return this.advanceStage(
              attempt,
              index,
              'session-lock',
              settlements,
              {
                kind: 'blocked',
                recovery: 'retry-startup',
                diagnostic: { code: SESSION_LOCK_UNAVAILABLE_CODE },
              },
              onPreferencesHydrated,
            );
          case 'waiting':
            this.runtimeState.set({
              phase: 'waiting-for-session',
              attempt,
              settlements,
            });
            return of({ kind: 'waiting', attempt, settlements } as const);
          default: {
            const unhandled: never = lock;
            void unhandled;
            return throwError(() => new Error('Unknown session lock outcome.'));
          }
        }
      }),
    );
  }

  private runSessionStage(
    attempt: number,
    index: number,
    stage: ApplicationStartupStage,
    settlements: readonly ApplicationStartupProducerSettlement[],
    onPreferencesHydrated: () => void,
  ): Observable<ApplicationStartOutcome> {
    const readiness = new ReplaySubject<void>(1);
    return this.sessionStartup.run(readiness).pipe(
      connect((events) =>
        events.pipe(
          take(1),
          switchMap((event) => {
            if (event.kind !== 'settled') {
              return throwError(
                () =>
                  new Error(
                    'Application Runtime session emitted live state before settlement.',
                  ),
              );
            }
            return this.advanceStage(
              attempt,
              index,
              stage,
              settlements,
              event.outcome,
              onPreferencesHydrated,
            );
          }),
          switchMap((outcome) => {
            if (outcome.kind === 'blocked') return of(outcome);
            return merge(
              events.pipe(
                switchMap((event) => {
                  if (event.kind === 'blocked') {
                    const current = this.runtimeState();
                    const currentSettlements =
                      'settlements' in current
                        ? current.settlements
                        : settlements;
                    return this.advanceStage(
                      attempt,
                      index,
                      stage,
                      currentSettlements,
                      event.outcome,
                      onPreferencesHydrated,
                    );
                  }
                  return throwError(
                    () =>
                      new Error(
                        'Application Runtime session prepared more than once.',
                      ),
                  );
                }),
              ),
              defer(() => {
                readiness.next();
                readiness.complete();
                return of(outcome);
              }),
            );
          }),
        ),
      ),
      finalize(() => readiness.complete()),
    );
  }

  private advanceStage(
    attempt: number,
    index: number,
    stage: ApplicationStartupStage,
    settlements: readonly ApplicationStartupProducerSettlement[],
    outcome: ApplicationStartupStageOutcome,
    onPreferencesHydrated: () => void,
  ): Observable<ApplicationStartOutcome> {
    const outcomeSettlements = stageSettlements(stage, outcome);
    const settledProducers = new Set(
      outcomeSettlements.map((settlement) => settlement.producer),
    );
    const nextSettlements = [
      ...settlements.filter(
        (settlement) => !settledProducers.has(settlement.producer),
      ),
      ...outcomeSettlements,
    ];
    if (outcome.kind === 'blocked') {
      const failure = {
        stage,
        recovery: outcome.recovery,
        ...(outcome.secondaryRecovery
          ? { secondaryRecovery: outcome.secondaryRecovery }
          : {}),
        diagnostic: outcome.diagnostic,
      } as const;
      const blocked = {
        kind: 'blocked',
        attempt,
        failure,
        settlements: withDependencySkips(stage, nextSettlements, []),
      } as const;
      this.runtimeState.set({
        phase: 'blocked',
        attempt,
        failure,
        settlements: blocked.settlements,
      });
      return of(blocked);
    }
    if (stage === 'preference-hydration') {
      onPreferencesHydrated();
    }
    return this.runStage(
      attempt,
      index + 1,
      nextSettlements,
      onPreferencesHydrated,
    );
  }
}
