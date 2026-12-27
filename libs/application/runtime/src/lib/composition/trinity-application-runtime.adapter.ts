import { Location } from '@angular/common';
import { ApplicationRef, Injectable, Injector, inject } from '@angular/core';
import {
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  Router,
} from '@angular/router';
import type { ApplicationRuntimeAdapter } from '../application-runtime.adapter';
import type {
  ApplicationRecoveryAdapterOutcome,
  ApplicationSessionEvent,
  ApplicationSessionLockOutcome,
  ApplicationStartupProducerSettlement,
  ApplicationStartupRecovery,
  ApplicationStartupStageOutcome,
} from '../application-runtime.models';
import { APPLICATION_STARTUP_PRODUCER_POLICIES } from '../application-startup.policy';
import { AppearanceEffects } from '@trinity/application/appearance';
import {
  AccountRuntimeService,
  type AccountRestoreFailure,
  type AccountRestoreResult,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  MentionIndexService,
  RetiredPushGatewayCleanup,
} from '@trinity/data-access/notifications';
import {
  AppConfigService,
  AppRestartService,
  DraftStoreService,
  RetiredDiagnosticLogCleanup,
  SESSION_LOCK_REQUIRED,
  SessionLockService,
  StoragePersistenceService,
} from '@trinity/platform-native';
import {
  HostCapabilitiesService,
  hostNegotiationRejected,
  type HostCapabilityManifest,
} from '@trinity/runtime/host';
import type {
  CapabilityContext,
  CapabilityRecoveryOutcome,
} from '@trinity/runtime/projection';
import { signalChanges } from '@trinity/util/ui';
import {
  Observable,
  Subject,
  TimeoutError,
  EMPTY,
  NEVER,
  catchError,
  concat,
  defaultIfEmpty,
  defer,
  filter,
  forkJoin,
  from,
  ignoreElements,
  map,
  merge,
  of,
  switchMap,
  take,
  takeUntil,
  tap,
  timeout,
} from 'rxjs';
import { AccountStartupHealthService } from './account-startup-health.service';
import { PreferenceStartupHealthService } from './preference-startup-health.service';
import { PreferenceEffectHealthService } from './preference-effect-health.service';
import { RoomOrderHealthService } from './room-order-health.service';
import {
  optionalProducerDegraded,
  optionalProducerReady,
} from './optional-startup-outcome';
import { TrinityApplicationSessionAdapter } from './trinity-application-session.adapter';
import { TrinityPreferenceStartupSources } from './trinity-preference-startup-sources';
import { HostSessionHealthService } from './host-session-health.service';
import { CapabilityHealthService } from '../capability-health.service';

const ready = (
  settlements: readonly ApplicationStartupProducerSettlement[] = [],
): ApplicationStartupStageOutcome => ({
  kind: 'ready',
  ...(settlements.length > 0 ? { settlements } : {}),
});

/**
 * How long the session-lock stage waits for the saved Appearance (local reads) before it asks
 * for the lock anyway: the stage has no deadline, so a stuck read must not hold startup.
 */
const SAVED_APPEARANCE_BUDGET_MS = 500;

const hostNegotiationFailed = {
  kind: 'blocked',
  recovery: 'retry-startup',
  diagnostic: { code: 'host-negotiation-failed' },
} as const satisfies ApplicationStartupStageOutcome;

const navigationFailed = {
  kind: 'blocked',
  recovery: 'retry-startup',
  diagnostic: { code: 'workspace-navigation-failed' },
} as const satisfies ApplicationStartupStageOutcome;

@Injectable({ providedIn: 'root' })
export class TrinityApplicationRuntimeAdapter implements ApplicationRuntimeAdapter {
  private readonly applicationRef = inject(ApplicationRef);
  private readonly injector = inject(Injector);
  private readonly appRestart = inject(AppRestartService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly host = inject(HostCapabilitiesService);
  private readonly accounts = inject(AccountRuntimeService);
  private readonly matrix = inject(MatrixClientService);
  private readonly session = inject(TrinityApplicationSessionAdapter);
  private readonly drafts = inject(DraftStoreService);
  private readonly retiredPushGateway = inject(RetiredPushGatewayCleanup);
  private readonly retiredDiagnosticLog = inject(RetiredDiagnosticLogCleanup);
  private readonly appConfig = inject(AppConfigService);
  private readonly storagePersistence = inject(StoragePersistenceService);
  private readonly accountHealth = inject(AccountStartupHealthService);
  private readonly preferenceHealth = inject(PreferenceStartupHealthService);
  private readonly preferenceEffects = inject(PreferenceEffectHealthService);
  private readonly mentionIndex = inject(MentionIndexService);
  private readonly roomOrderHealth = inject(RoomOrderHealthService);
  private readonly preferenceSources = inject(TrinityPreferenceStartupSources);
  private readonly hostHealth = inject(HostSessionHealthService);
  private readonly health = inject(CapabilityHealthService);
  private readonly sessionLock = inject(SessionLockService);
  private readonly sessionLockRequired = inject(SESSION_LOCK_REQUIRED);
  private readonly appearance = inject(AppearanceEffects);
  private savedAppearanceApplied = false;
  private readonly healthContexts = new Map<string, CapabilityContext>();
  // Version stamped into CapabilityHealthFact.generation and compared by recover(); not a latest-wins guard.
  private readonly healthGenerations = new Map<string, number>();
  private manifest: HostCapabilityManifest | null = null;
  private accountRecoveryId: string | null = null;
  private preferenceResetAttempt: number | null = null;
  private workspaceNavigationStarted = false;
  private workspaceUrl: string | null = null;
  private restoredUrl: string | null = null;
  private keptUrl: string | null = null;
  /** Emits when a Workspace restoration starts; releases the one it supersedes. */
  private readonly workspaceRestorations = new Subject<void>();

  negotiateHost(): Observable<ApplicationStartupStageOutcome> {
    return this.host.manifest().pipe(
      map((manifest) => {
        // Going on would store secrets without the keychain the host never got to offer.
        if (hostNegotiationRejected(manifest)) return hostNegotiationFailed;
        this.manifest = manifest;
        const protocolMismatch = Object.values(manifest.operations).some(
          (support) =>
            support.kind === 'unavailable' &&
            support.reason === 'protocol-mismatch',
        );
        this.reportHostContract(protocolMismatch);
        return ready();
      }),
      catchError(() => of(hostNegotiationFailed)),
    );
  }

  acquireSessionLock(): Observable<ApplicationSessionLockOutcome> {
    return concat(
      this.applySavedAppearance(),
      defer(() => this.acquireLock()),
    );
  }

  /**
   * A browser tab may stop on a notice (another tab, or no secure connection) before
   * preferences hydrate, so it shows the user's saved Appearance first. Read-only and once;
   * Electron and native apps take no lock and keep their usual startup.
   */
  private applySavedAppearance(): Observable<never> {
    return defer(() => {
      if (!this.sessionLockRequired || this.savedAppearanceApplied) {
        return EMPTY;
      }
      this.savedAppearanceApplied = true;
      return this.appearance.applySaved().pipe(
        timeout({ first: SAVED_APPEARANCE_BUDGET_MS, with: () => EMPTY }),
        ignoreElements(),
        catchError(() => EMPTY),
      );
    });
  }

  private acquireLock(): Observable<ApplicationSessionLockOutcome> {
    return this.sessionLock.acquire().pipe(
      map((acquisition): ApplicationSessionLockOutcome => {
        switch (acquisition) {
          case 'held':
          case 'not-required':
            return { kind: 'held' };
          case 'waiting':
            return { kind: 'waiting' };
          case 'unavailable':
            return { kind: 'unavailable' };
          default: {
            const unhandled: never = acquisition;
            void unhandled;
            return { kind: 'unavailable' };
          }
        }
      }),
      // Never start without the lock.
      catchError(() => of({ kind: 'unavailable' } as const)),
    );
  }

  awaitSessionLock(): Observable<void> {
    return this.sessionLock.granted();
  }

  hydratePreferences(): Observable<ApplicationStartupStageOutcome> {
    return forkJoin({
      preferences: this.preferenceHealth.hydrate(
        this.preferenceSources.sources(),
      ),
      // Drafts are deliberately outside preference policy and the exported reset catalogue.
      drafts: defer(() => from(this.drafts.init())).pipe(
        catchError(() => of(void 0)),
      ),
      // Keys from the retired push gateway setting; never read, deleted before anything runs.
      retiredPushGateway: this.retiredPushGateway.run(),
      // The retired diagnostic log's database and setting, which may still be on this device.
      retiredDiagnosticLog: this.retiredDiagnosticLog.run(),
    }).pipe(map(({ preferences }) => preferences));
  }

  restoreAccounts(): Observable<ApplicationStartupStageOutcome> {
    return this.accounts.restoreSavedAccounts().pipe(
      map((result) => {
        this.accountHealth.report(result.accounts);
        this.accountRecoveryId =
          result.kind === 'active-account-unavailable'
            ? result.activeAccountId
            : null;
        switch (result.kind) {
          case 'no-accounts':
          case 'restored':
            return ready();
          case 'restored-with-inactive-failures':
            return ready();
          case 'active-account-unavailable':
            // A locked keychain, a failed storage read or a native store that is busy or
            // unreachable is an outage: a retry may open the Account. Offering only removal
            // there would delete a store that is fine.
            // Removal stays reachable as a confirmed second choice: a key that is truly
            // gone but reads as unavailable (no keyring, a replaced one, an invalidated
            // Keystore) would otherwise leave only retries. It is never run on its own.
            switch (activeFailure(result)) {
              case 'secure-storage-unavailable':
                return {
                  kind: 'blocked',
                  recovery: 'retry-startup',
                  secondaryRecovery: 'reauthenticate',
                  diagnostic: { code: 'account-secure-storage-unavailable' },
                } as const;
              case 'corrupt-local-state':
              case 'crypto-store-unavailable':
                return {
                  kind: 'blocked',
                  recovery: 'retry-startup',
                  secondaryRecovery: 'reauthenticate',
                  diagnostic: { code: 'account-local-state-unavailable' },
                } as const;
              // The session may be fine: a homeserver that did not answer in time ends here.
              case 'timed-out':
              case 'transient-network':
              case 'crypto-failure':
              case 'unexpected':
                return {
                  kind: 'blocked',
                  recovery: 'retry-startup',
                  secondaryRecovery: 'reauthenticate',
                  diagnostic: { code: 'active-account-unavailable' },
                } as const;
            }
            // Its sign-in page brings it back with its keys; a removal blocker would not.
            if (this.matrix.reauthTargets().includes(result.activeAccountId)) {
              return ready();
            }
            return {
              kind: 'blocked',
              recovery: 'reauthenticate',
              diagnostic: { code: 'active-account-unavailable' },
            } as const;
          case 'local-state-unavailable':
            // Any thrown registry read lands here, a passing bridge error included.
            return {
              kind: 'blocked',
              recovery: 'retry-startup',
              secondaryRecovery: 'reset-installation',
              diagnostic: { code: 'account-local-state-unavailable' },
            } as const;
          case 'transition-in-progress':
            return {
              kind: 'blocked',
              recovery: 'retry-startup',
              diagnostic: { code: 'account-transition-in-progress' },
            } as const;
        }
      }),
      catchError(() =>
        of({
          kind: 'blocked',
          recovery: 'retry-startup',
          diagnostic: { code: 'account-restoration-failed' },
        } as const),
      ),
    );
  }

  establishSessionCapabilities(): Observable<ApplicationStartupStageOutcome> {
    return defer(() => {
      const badgeSupport = this.manifest?.operations.badge;
      if (badgeSupport) this.hostHealth.badgeSupport(badgeSupport);
      const persistence =
        APPLICATION_STARTUP_PRODUCER_POLICIES['browser-storage-persistence'];
      return forkJoin({
        ordering: this.roomOrderHealth
          .hydrate()
          .pipe(
            map((outcome) =>
              outcome.kind === 'ready'
                ? optionalProducerReady('room-order')
                : optionalProducerDegraded(
                    'room-order',
                    'room-order-hydration-degraded',
                  ),
            ),
          ),
        persistence: defer(() =>
          this.storagePersistence.offered()
            ? this.storagePersistence.requestPersistence()
            : of(null),
        ).pipe(
          timeout({ first: persistence.budgetMs }),
          map((persisted) =>
            persisted === null
              ? this.storageNotOffered()
              : persisted
                ? this.storageReady()
                : this.storageDegraded('storage-persistence-denied'),
          ),
          defaultIfEmpty(
            this.storageDegraded('storage-persistence-unavailable'),
          ),
          catchError((error: unknown) =>
            of(
              this.storageDegraded(
                error instanceof TimeoutError
                  ? persistence.timeoutCode
                  : 'storage-persistence-unavailable',
              ),
            ),
          ),
        ),
        space: defer(() => this.storagePersistence.spaceLow()).pipe(
          timeout({ first: persistence.budgetMs }),
          // An estimate that never answers says nothing about space, so report nothing.
          map((low) => this.reportSpace(low)),
          catchError(() => of(undefined)),
        ),
      }).pipe(
        map(({ ordering, persistence }) =>
          ready([ordering.settlement, persistence.settlement]),
        ),
      );
    });
  }

  restoreWorkspace(): Observable<ApplicationStartupStageOutcome> {
    return defer(() => {
      this.workspaceUrl ??= this.location.path(true) || '/';
      this.workspaceRestorations.next();
      let navigation: Observable<boolean>;
      if (!this.workspaceNavigationStarted) {
        this.workspaceNavigationStarted = true;
        navigation = this.boundInitialNavigation(
          this.initialWorkspaceNavigation(),
        );
      } else {
        // A user who moved on since a restoration keeps their page on this and later
        // retries: the launch URL may be a spent sign-in callback. With no account the page
        // is not theirs to keep, and the launch URL's guard sends them to sign in.
        if (this.restoredUrl !== null && this.router.url !== this.restoredUrl) {
          this.keptUrl = this.router.url;
        }
        navigation = this.navigateWorkspace(
          this.keptUrl !== null && this.accounts.hasActiveAccount()
            ? this.keptUrl
            : this.workspaceUrl,
        );
      }
      return navigation.pipe(
        take(1),
        switchMap((navigated) =>
          navigated
            ? of(ready())
            : this.navigateWorkspace('/').pipe(
                map((fallback) =>
                  fallback ? this.workspaceFallback() : navigationFailed,
                ),
              ),
        ),
        tap(() => (this.restoredUrl = this.router.url)),
        takeUntil(this.workspaceRestorations),
        defaultIfEmpty(navigationFailed),
      );
    });
  }

  awaitReadiness(): Observable<ApplicationStartupStageOutcome> {
    return this.applicationRef.isStable.pipe(
      filter(Boolean),
      take(1),
      map(() => ready()),
    );
  }

  accountToRemove(): string | null {
    return this.accounts.activeAccountId() ?? this.accountRecoveryId;
  }

  recover(
    recovery: ApplicationStartupRecovery,
  ): Observable<ApplicationRecoveryAdapterOutcome> {
    switch (recovery) {
      case 'retry-startup':
        return of({ kind: 'ready' });
      case 'reset-preferences':
        return defer(() =>
          this.preferenceResetAttempt === null
            ? this.appConfig.resetToDefaults()
            : this.appConfig.retryResetToDefaults(this.preferenceResetAttempt),
        ).pipe(
          map((outcome): ApplicationRecoveryAdapterOutcome => {
            if (outcome.kind === 'completed') {
              this.preferenceResetAttempt = null;
              return { kind: 'ready' };
            }
            if (outcome.kind === 'partial') {
              this.preferenceResetAttempt = outcome.attempt;
            }
            return { kind: 'unavailable', reason: 'recovery-failed' };
          }),
          catchError(() =>
            of({ kind: 'unavailable', reason: 'recovery-failed' } as const),
          ),
        );
      case 'reauthenticate':
        return defer(() => {
          const accountId = this.accountToRemove();
          if (!accountId) return of({ kind: 'ready' } as const);
          return this.accounts.signOutAccount(accountId).pipe(
            map((outcome): ApplicationRecoveryAdapterOutcome => {
              if (outcome.kind === 'ready') {
                this.accountRecoveryId = null;
                return { kind: 'ready' };
              }
              if (outcome.kind === 'uncertain-cleanup') {
                return {
                  kind: 'unavailable',
                  reason: 'cleanup-in-progress',
                  cleanup: {
                    issues: outcome.issues,
                    pending: outcome.pending,
                  },
                };
              }
              if (outcome.kind === 'partial-cleanup') {
                return {
                  kind: 'unavailable',
                  reason: 'partial-cleanup',
                  cleanup: { issues: outcome.issues },
                };
              }
              return {
                kind: 'unavailable',
                reason:
                  outcome.kind === 'transition-in-progress'
                    ? 'transition-in-progress'
                    : 'recovery-failed',
              };
            }),
          );
        });
      case 'reset-installation':
        return this.accounts.resetInstallation().pipe(
          // `restartAfterErase` replaces this document. Resuming startup here instead would keep
          // what services read before the erase, an App lock with no PIN among it.
          switchMap((outcome) =>
            outcome.kind === 'ready' ? NEVER : of(outcome),
          ),
          map((outcome): ApplicationRecoveryAdapterOutcome => {
            if (outcome.kind === 'transition-in-progress') {
              return { kind: 'unavailable', reason: 'transition-in-progress' };
            }
            if (outcome.kind === 'uncertain-cleanup') {
              return {
                kind: 'unavailable',
                reason: 'cleanup-in-progress',
                cleanup: {
                  issues: outcome.issues,
                  pending: outcome.pending,
                },
              };
            }
            return {
              kind: 'unavailable',
              reason: 'partial-cleanup',
              cleanup: { issues: outcome.issues },
            };
          }),
          catchError(() =>
            of({ kind: 'unavailable', reason: 'recovery-failed' } as const),
          ),
        );
    }
  }

  runSession(readiness: Observable<void>): Observable<ApplicationSessionEvent> {
    return this.session.run(readiness);
  }

  runPreferenceLifetime(): Observable<never> {
    return merge(
      this.preferenceEffects.run(),
      // Here, not with the session's lifetimes: those start after account restoration has
      // started the clients syncing, and a catch-up batch landing first would be lost.
      this.mentionIndex.run(),
      this.restartAfterErase(),
    );
  }

  /** Whoever asked for the erase: one that outlives their wait must still end in a restart. */
  private restartAfterErase(): Observable<never> {
    return signalChanges(() => this.accounts.lifecycle(), this.injector).pipe(
      filter(
        (state) =>
          state.phase === 'settled' &&
          state.operation === 'resetting-installation' &&
          state.outcome.kind === 'ready',
      ),
      tap(() => this.appRestart.restart()),
      ignoreElements(),
    );
  }

  private reportHostContract(protocolMismatch: boolean): void {
    this.reportHealth(
      'host',
      'contract',
      protocolMismatch ? 'degraded' : 'available',
      protocolMismatch ? 'host-protocol-mismatch' : 'host-contract-ready',
      () =>
        this.host.manifest().pipe(
          take(1),
          map((manifest): CapabilityRecoveryOutcome => {
            this.manifest = manifest;
            const mismatch = Object.values(manifest.operations).some(
              (support) =>
                support.kind === 'unavailable' &&
                support.reason === 'protocol-mismatch',
            );
            this.reportHostContract(mismatch);
            return mismatch ? { kind: 'failure' } : { kind: 'success' };
          }),
          catchError(() => of({ kind: 'failure' } as const)),
        ),
    );
  }

  private storageReady() {
    this.reportStorage('available', 'storage-persistence-ready');
    return optionalProducerReady('browser-storage-persistence');
  }

  /** The host can never grant persistence (the iOS app): nothing to warn about or retry. */
  private storageNotOffered() {
    this.reportStorage('not-applicable', 'storage-persistence-not-offered');
    return optionalProducerReady('browser-storage-persistence');
  }

  private storageDegraded(code: string) {
    this.reportStorage('degraded', code);
    return optionalProducerDegraded('browser-storage-persistence', code);
  }

  private reportStorage(
    condition: 'available' | 'degraded' | 'not-applicable',
    code: string,
  ): void {
    this.reportHealth('storage', 'persistence', condition, code, () =>
      defer(() => this.storagePersistence.requestPersistence()).pipe(
        take(1),
        map((persisted): CapabilityRecoveryOutcome => {
          if (persisted) {
            this.reportStorage('available', 'storage-persistence-ready');
            return { kind: 'success' };
          }
          this.reportStorage('degraded', 'storage-persistence-denied');
          return { kind: 'failure' };
        }),
        catchError(() => of({ kind: 'failure' } as const)),
      ),
    );
  }

  private reportSpace(low: boolean): void {
    this.reportHealth(
      'storage',
      'space',
      low ? 'degraded' : 'available',
      low ? 'storage-space-low' : 'storage-space-ready',
      () =>
        defer(() => this.storagePersistence.spaceLow()).pipe(
          map((stillLow): CapabilityRecoveryOutcome => {
            this.reportSpace(stillLow);
            return { kind: stillLow ? 'failure' : 'success' };
          }),
        ),
    );
  }

  private workspaceFallback(): ApplicationStartupStageOutcome {
    this.health.incident({
      context: this.context('workspace:routing'),
      capability: 'workspace',
      operation: 'routing',
      code: 'workspace-safe-root-fallback',
    });
    return ready();
  }

  private reportHealth(
    capability: string,
    operation: string,
    condition: 'available' | 'degraded' | 'not-applicable',
    code: string,
    recovery: () => Observable<CapabilityRecoveryOutcome>,
  ): void {
    const key = `${capability}:${operation}`;
    const generation = (this.healthGenerations.get(key) ?? 0) + 1;
    this.healthGenerations.set(key, generation);
    this.health.report(
      {
        capability,
        operation,
        context: this.context(key),
        generation,
        demanded: condition !== 'not-applicable',
        preparation: condition === 'degraded' ? 'failed' : 'acknowledged',
        ownership: 'released',
        condition,
        code,
      },
      recovery,
    );
  }

  private context(key: string): CapabilityContext {
    const context = this.healthContexts.get(key) ?? Symbol(key);
    this.healthContexts.set(key, context);
    return context;
  }

  private initialWorkspaceNavigation(): Observable<boolean> {
    return new Observable<boolean>((subscriber) => {
      const events = this.router.events
        .pipe(
          filter(
            (event) =>
              event instanceof NavigationEnd ||
              event instanceof NavigationError ||
              event instanceof NavigationSkipped,
          ),
          take(1),
          map(
            (event) =>
              event instanceof NavigationEnd ||
              event instanceof NavigationSkipped,
          ),
        )
        .subscribe((navigated) => {
          subscriber.next(navigated);
          subscriber.complete();
        });
      try {
        this.router.initialNavigation();
        // It does nothing after a Back or Forward made before this, while another tab ran Trinity.
        if (this.router.currentNavigation() === null) {
          events.unsubscribe();
          return this.navigateWorkspace(
            this.location.path(true) || '/',
          ).subscribe(subscriber);
        }
      } catch {
        subscriber.next(false);
        subscriber.complete();
      }
      return () => events.unsubscribe();
    });
  }

  private navigateWorkspace(url: string): Observable<boolean> {
    // Reload: a retry often targets the URL already shown, which the router would skip.
    return defer(() =>
      from(
        this.router.navigateByUrl(url, {
          replaceUrl: true,
          onSameUrlNavigation: 'reload',
        }),
      ),
    ).pipe(
      timeout({
        first: APPLICATION_STARTUP_PRODUCER_POLICIES.workspace.attemptBudgetMs,
        with: () => of(false),
      }),
      catchError(() => of(false)),
    );
  }

  private boundInitialNavigation(
    navigation: Observable<boolean>,
  ): Observable<boolean> {
    return navigation.pipe(
      timeout({
        first: APPLICATION_STARTUP_PRODUCER_POLICIES.workspace.attemptBudgetMs,
        with: () => of(false),
      }),
    );
  }
}

/** The active Account's restore failure, when it failed. */
function activeFailure(
  result: AccountRestoreResult,
): AccountRestoreFailure | 'timed-out' | null {
  const active = result.accounts.find((account) => account.role === 'active');
  if (active?.kind === 'timed-out') return 'timed-out';
  return active?.kind === 'failed' ? active.failure : null;
}
