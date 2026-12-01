import { Location } from '@angular/common';
import {
  Component,
  EnvironmentInjector,
  createEnvironmentInjector,
  inject,
  signal,
  type Type,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import {
  NavigationError,
  Router,
  provideRouter,
  type Event as RouterEvent,
} from '@angular/router';
import { authGuard } from '../auth.guard';
import { SwUpdate } from '@angular/service-worker';
import { NavigationFocusService } from '../navigation-focus.service';
import { CapabilityHealthService } from '../capability-health.service';
import {
  AppearanceEffects,
  AppearancePreferences,
  type AppearanceHydrationOutcome,
} from '@trinity/application/appearance';
import { BadgeCoordinator } from '@trinity/application/badge';
import {
  WorkspaceBackService,
  WorkspaceNavigationService,
} from '@trinity/application/workspace';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  AccountRuntimeService,
  type AccountRestoreOutcome,
  type AccountRestoreResult,
  type AccountRuntimeState,
  type NewDeviceEstablishment,
} from '@trinity/data-access/accounts';
import { GifSettingsService } from '@trinity/data-access/gif';
import {
  IdentityLifetime,
  type IdentityLifetimeEvent,
} from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  NotificationLifetime,
  NativePushLifetime,
  MentionIndexService,
  NotificationService,
  RetiredPushGatewayCleanup,
  PushHandoffService,
  PushService,
} from '@trinity/data-access/notifications';
import { RoomAdministrationLifetime } from '@trinity/data-access/room-administration';
import {
  AccountScopeService,
  RoomLibraryLifetime,
  type RoomOrderRuntimeEvent,
  type RoomOrderHydrationOutcome,
  type RoomLibraryLifetimeEvent,
  SpaceRoomOrderService,
} from '@trinity/data-access/room-library';
import {
  TrustDeviceConfirmationService,
  TrustLifetime,
  type TrustLifetimeEvent,
} from '@trinity/data-access/trust';
import {
  AppConfigService,
  DateTimeFormatService,
  DraftStoreService,
  FeatureFlagsService,
  KeyboardShortcutsService,
  MessageGestureSettingsService,
  NativeNavigationService,
  PrivacySettingsService,
  RetiredDiagnosticLogCleanup,
  SESSION_LOCK_REQUIRED,
  SessionLockService,
  ShellLayoutService,
  StoragePersistenceService,
  SystemLineSettingsService,
} from '@trinity/platform-native';
import {
  HOST_OPERATIONS,
  HostBackService,
  HostCapabilitiesService,
  HostDeepLinksService,
  HostUpdatesService,
  unavailableHostManifest,
  type HostCapabilityManifest,
  type HostOperationOutcome,
} from '@trinity/runtime/host';
import { TIMERS } from '@trinity/testing';
import { MockProvider, ngMocks } from 'ng-mocks';
import {
  EMPTY,
  NEVER,
  Observable,
  Subject,
  firstValueFrom,
  of,
  throwError,
  toArray,
} from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { TrinityApplicationRuntimeAdapter } from './trinity-application-runtime.adapter';
import { APPLICATION_STARTUP_PRODUCER_POLICIES } from '../application-startup.policy';
import { WhatsNewLauncherAdapter } from './whats-new-launcher.adapter';
import { UnprotectedStorageNotice } from './unprotected-storage.presenter';
import { WorkspaceApplicationSurfacePresenterAdapter } from './workspace-application-surface.presenter';
import { WorkspaceRoutedSurfaceAdapter } from './workspace-routed-surface.adapter';
import { TrinityApplicationSessionAdapter } from './trinity-application-session.adapter';
import { AccountStartupHealthService } from './account-startup-health.service';
import { PreferenceStartupHealthService } from './preference-startup-health.service';
import { PreferenceEffectHealthService } from './preference-effect-health.service';
import { RoomOrderHealthService } from './room-order-health.service';
import { TrinityPreferenceStartupSources } from './trinity-preference-startup-sources';
import { HostSessionHealthService } from './host-session-health.service';

describe('TrinityApplicationRuntimeAdapter', () => {
  let events: Subject<RouterEvent>;
  let initialNavigation: ReturnType<typeof vi.fn>;
  let navigateByUrl: ReturnType<typeof vi.fn>;
  let restoreAccounts: Mock<() => Observable<AccountRestoreResult>>;
  let retryInactiveAccount: Mock<AccountRuntimeService['retryInactiveAccount']>;
  let lateInactiveOutcomes: Subject<AccountRestoreOutcome>;
  let hostManifest: Subject<HostCapabilityManifest>;
  let appearanceHydrate: Mock<() => Observable<AppearanceHydrationOutcome>>;
  let appearanceRecover: Mock<AppearancePreferences['recoverHydration']>;
  let badgeSession: Subject<HostOperationOutcome>;
  let appearanceSession: Subject<never>;
  let mentionIndexRun: Subject<never>;
  let notificationSession: Subject<never>;
  let focusSession: Subject<void>;
  let routedSession: Subject<void>;
  let surfaceSession: Subject<void>;
  let orderSession: Subject<RoomOrderRuntimeEvent>;
  let roomLibrarySession: Subject<RoomLibraryLifetimeEvent>;
  let trustSession: Subject<TrustLifetimeEvent>;
  let identitySession: Subject<IdentityLifetimeEvent>;
  let deepLinks: Subject<{ readonly url: string }>;
  let backIntents: Subject<{ readonly canGoBack: boolean }>;
  let versionUpdates: Subject<never>;
  let unrecoverable: Subject<never>;
  let dialogOpen: ReturnType<typeof signal<boolean>>;
  let workspaceActive: ReturnType<typeof signal<boolean>>;
  let setHistoryGesturesEnabled: Mock<
    NativeNavigationService['setHistoryGesturesEnabled']
  >;
  let signOutAccount: Mock<AccountRuntimeService['signOutAccount']>;
  let resetInstallation: Mock<AccountRuntimeService['resetInstallation']>;
  let resetPreferences: Mock<AppConfigService['resetToDefaults']>;
  let retryResetPreferences: Mock<AppConfigService['retryResetToDefaults']>;
  let activeAccountId: ReturnType<typeof signal<string | null>>;
  let updateCheck: Mock<HostUpdatesService['check']>;
  let hydrateOrder: Mock<() => Observable<RoomOrderHydrationOutcome>>;
  let requestPersistence: Mock<StoragePersistenceService['requestPersistence']>;
  let persistenceOffered: Mock<StoragePersistenceService['offered']>;
  let spaceLow: Mock<StoragePersistenceService['spaceLow']>;
  let acquireLock: Mock<SessionLockService['acquire']>;
  let applySavedAppearance: Mock<AppearanceEffects['applySaved']>;
  let lockGranted: Subject<void>;
  let health: CapabilityHealthService;
  let adapter: TrinityApplicationRuntimeAdapter;

  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    events = new Subject<RouterEvent>();
    initialNavigation = vi.fn();
    navigateByUrl = vi.fn().mockResolvedValue(true);
    restoreAccounts = vi.fn<() => Observable<AccountRestoreResult>>(() =>
      of({
        kind: 'no-accounts' as const,
        accounts: [],
      }),
    );
    retryInactiveAccount = vi.fn(() => of({ kind: 'unavailable' as const }));
    lateInactiveOutcomes = new Subject<AccountRestoreOutcome>();
    hostManifest = new Subject<HostCapabilityManifest>();
    appearanceHydrate = vi.fn<() => Observable<AppearanceHydrationOutcome>>(
      () => of({ kind: 'ready', hydrated: 9 }),
    );
    appearanceRecover = vi.fn<AppearancePreferences['recoverHydration']>(() =>
      of({ kind: 'ready', hydrated: 9 }),
    );
    badgeSession = new Subject<HostOperationOutcome>();
    appearanceSession = new Subject<never>();
    mentionIndexRun = new Subject<never>();
    notificationSession = new Subject<never>();
    focusSession = new Subject<void>();
    routedSession = new Subject<void>();
    surfaceSession = new Subject<void>();
    orderSession = new Subject<RoomOrderRuntimeEvent>();
    roomLibrarySession = new Subject<RoomLibraryLifetimeEvent>();
    trustSession = new Subject<TrustLifetimeEvent>();
    identitySession = new Subject<IdentityLifetimeEvent>();
    deepLinks = new Subject<{ readonly url: string }>();
    backIntents = new Subject<{ readonly canGoBack: boolean }>();
    versionUpdates = new Subject<never>();
    unrecoverable = new Subject<never>();
    dialogOpen = signal(false);
    workspaceActive = signal(false);
    setHistoryGesturesEnabled =
      vi.fn<NativeNavigationService['setHistoryGesturesEnabled']>();
    signOutAccount = vi.fn<AccountRuntimeService['signOutAccount']>(() =>
      of({
        kind: 'ready' as const,
        accountId: '@active:example.org',
        activeAccountId: null,
        remainingAccountIds: [],
      }),
    );
    resetInstallation = vi.fn<AccountRuntimeService['resetInstallation']>(() =>
      of({ kind: 'ready' as const }),
    );
    resetPreferences = vi.fn<AppConfigService['resetToDefaults']>(() =>
      of({ kind: 'completed', attempt: 1, entries: [] }),
    );
    retryResetPreferences = vi.fn<AppConfigService['retryResetToDefaults']>(
      () => of({ kind: 'completed', attempt: 2, entries: [] }),
    );
    activeAccountId = signal<string | null>('@active:example.org');
    updateCheck = vi.fn<HostUpdatesService['check']>(() =>
      of({ kind: 'completed' as const }),
    );
    hydrateOrder = vi.fn<() => Observable<RoomOrderHydrationOutcome>>(() =>
      of({ kind: 'ready', accounts: [] }),
    );
    requestPersistence = vi.fn<StoragePersistenceService['requestPersistence']>(
      () => of(true),
    );
    persistenceOffered = vi.fn<StoragePersistenceService['offered']>(
      () => true,
    );
    spaceLow = vi.fn<StoragePersistenceService['spaceLow']>(() =>
      Promise.resolve(false),
    );
    acquireLock = vi.fn<SessionLockService['acquire']>(() =>
      of('held' as const),
    );
    lockGranted = new Subject<void>();
    applySavedAppearance = vi.fn<AppearanceEffects['applySaved']>(() =>
      of(undefined),
    );
    const promiseInit = () => ({ init: vi.fn().mockResolvedValue(undefined) });
    TestBed.configureTestingModule({
      providers: [
        TrinityApplicationRuntimeAdapter,
        {
          provide: Router,
          useValue: {
            events,
            url: '/rooms',
            initialNavigation,
            navigateByUrl,
            navigate: vi.fn().mockResolvedValue(true),
          },
        },
        MockProvider(Location, { path: () => '/rooms', back: vi.fn() }),
        MockProvider(WhatsNewLauncherAdapter, { runPending: () => EMPTY }),
        MockProvider(UnprotectedStorageNotice, {
          runPendingNotice: () => EMPTY,
        }),
        MockProvider(HostCapabilitiesService, { manifest: () => hostManifest }),
        MockProvider(AccountRuntimeService, {
          restoreSavedAccounts: restoreAccounts,
          retryInactiveAccount,
          inactiveRestoreOutcomes: lateInactiveOutcomes,
          activeAccountId,
          signOutAccount,
          resetInstallation,
          newDevices: NEVER,
        }),
        MockProvider(PushService, {
          run: () => EMPTY,
        }),
        MockProvider(NativePushLifetime, {
          run: () => EMPTY,
          recover: () => of({ kind: 'success' as const }),
        }),
        MockProvider(PushHandoffService, {
          run: () => EMPTY,
          clearRoom: () => of(void 0),
          writeNotificationText: () => of(void 0),
          clearDelivered: () => of(void 0),
          notificationTextLost: EMPTY,
        }),
        MockProvider(BadgeCoordinator, { run: () => badgeSession }),
        MockProvider(NotificationService, { run: () => notificationSession }),
        MockProvider(SwUpdate, {
          isEnabled: true,
          unrecoverable,
          versionUpdates,
          checkForUpdate: vi.fn().mockResolvedValue(false),
        }),
        MockProvider(TrnToastService),
        MockProvider(TrnSurfaceService, {
          openState: dialogOpen,
          hasOpen: () => false,
        }),
        MockProvider(WorkspaceBackService, {
          hasActive: workspaceActive,
          activeSurface: signal(null),
          activeOwnsTopmostOverlay: () => false,
        }),
        MockProvider(WorkspaceNavigationService, {
          navigate: () => of({ kind: 'ready', change: 'committed' }),
        }),
        MockProvider(NativeNavigationService, { setHistoryGesturesEnabled }),
        MockProvider(HostDeepLinksService, {
          support: () => of({ kind: 'supported' }),
          received: deepLinks,
        }),
        MockProvider(HostBackService, {
          support: () => of({ kind: 'supported' }),
          intents: backIntents,
        }),
        MockProvider(HostUpdatesService, { check: updateCheck }),
        MockProvider(NavigationFocusService, { run: () => focusSession }),
        MockProvider(WorkspaceRoutedSurfaceAdapter, {
          roomProjectionDemand: signal(true).asReadonly(),
          run: () => routedSession,
        }),
        MockProvider(WorkspaceApplicationSurfacePresenterAdapter, {
          run: () => surfaceSession,
        }),
        MockProvider(MentionIndexService, { run: () => mentionIndexRun }),
        MockProvider(AppearanceEffects, {
          run: () => appearanceSession,
          applySaved: applySavedAppearance,
        }),
        MockProvider(AppearancePreferences, {
          hydrate: appearanceHydrate,
          recoverHydration: appearanceRecover,
        }),
        MockProvider(ShellLayoutService, promiseInit()),
        MockProvider(FeatureFlagsService, promiseInit()),
        MockProvider(PrivacySettingsService, {
          init: () => of({ kind: 'ready' as const, hydrated: 3 }),
          recoverHydration: () => of({ kind: 'ready' as const, hydrated: 1 }),
        }),
        MockProvider(DraftStoreService, promiseInit()),
        MockProvider(SystemLineSettingsService, promiseInit()),
        MockProvider(MessageGestureSettingsService, promiseInit()),
        MockProvider(DateTimeFormatService, promiseInit()),
        MockProvider(KeyboardShortcutsService, promiseInit()),
        MockProvider(GifSettingsService, promiseInit()),
        MockProvider(AccountScopeService, {
          init: () => of({ kind: 'ready' as const, hydrated: 1 }),
          recoverHydration: () => of({ kind: 'ready' as const, hydrated: 1 }),
        }),
        MockProvider(AppConfigService, {
          resetToDefaults: resetPreferences,
          retryResetToDefaults: retryResetPreferences,
        }),
        MockProvider(RetiredPushGatewayCleanup, {
          run: vi.fn(() => of(void 0)),
        }),
        MockProvider(RetiredDiagnosticLogCleanup, {
          run: vi.fn(() => of(void 0)),
        }),
        MockProvider(SpaceRoomOrderService, {
          hydrateKnownAccounts: hydrateOrder,
          knownAccountIds: () => ['@active:example.org'],
          retryHydration: () =>
            of({ accountId: '@active:example.org', kind: 'ready' as const }),
          run: () => orderSession,
        }),
        MockProvider(RoomLibraryLifetime, {
          run: () => roomLibrarySession,
        }),
        MockProvider(TrustLifetime, { run: () => trustSession }),
        MockProvider(IdentityLifetime, { run: () => identitySession }),
        MockProvider(NotificationLifetime, {
          run: () => of({ kind: 'prepared' as const }),
          recover: () => of({ kind: 'success' as const }),
        }),
        MockProvider(RoomAdministrationLifetime, {
          run: () => of({ kind: 'prepared' as const }),
          recover: () => of({ kind: 'success' as const }),
        }),
        MockProvider(StoragePersistenceService, {
          requestPersistence,
          offered: persistenceOffered,
          spaceLow,
        }),
        MockProvider(SessionLockService, {
          acquire: acquireLock,
          granted: () => lockGranted,
        }),
        { provide: SESSION_LOCK_REQUIRED, useValue: true },
      ],
    });
    adapter = TestBed.inject(TrinityApplicationRuntimeAdapter);
    health = TestBed.inject(CapabilityHealthService);
  });

  it('keeps preference hydration cold', async () => {
    const hydration = adapter.hydratePreferences();
    expect(appearanceHydrate).not.toHaveBeenCalled();

    await firstValueFrom(hydration);

    expect(appearanceHydrate).toHaveBeenCalledOnce();
  });

  it('deletes the retired push gateway keys while hydrating preferences', async () => {
    await firstValueFrom(adapter.hydratePreferences());

    expect(
      TestBed.inject(RetiredPushGatewayCleanup).run,
    ).toHaveBeenCalledOnce();
  });

  it('deletes the retired diagnostic log while hydrating preferences', async () => {
    await firstValueFrom(adapter.hydratePreferences());

    expect(
      TestBed.inject(RetiredDiagnosticLogCleanup).run,
    ).toHaveBeenCalledOnce();
  });

  it('keeps declared preference defaults when one initializer rejects', async () => {
    appearanceHydrate.mockReturnValueOnce(
      new Observable((subscriber) =>
        subscriber.error(new Error('preferences unavailable')),
      ),
    );
    await expect(firstValueFrom(adapter.hydratePreferences())).resolves.toEqual(
      {
        kind: 'ready',
        settlements: [
          {
            producer: 'preference-hydration',
            stage: 'preference-hydration',
            status: 'degraded',
            diagnostic: { code: 'preference-hydration-degraded' },
          },
        ],
      },
    );
    expect(health.problems()[0]).toMatchObject({
      capability: 'preferences',
      operation: 'hydrate-appearance',
      code: 'appearance-hydration-failed',
    });

    await expect(
      firstValueFrom(adapter.establishSessionCapabilities()),
    ).resolves.toMatchObject({ kind: 'ready' });
    expect(updateCheck).not.toHaveBeenCalled();
  });

  it('publishes scoped health and exact recovery for partial Appearance hydration', async () => {
    const failures = [
      {
        preferenceId: 'design-system.theme',
        recovery: 'reset-preference' as const,
        diagnostic: { code: 'preference-migration-rejected' as const },
      },
    ];
    appearanceHydrate.mockReturnValueOnce(
      of({
        kind: 'partial',
        hydrated: 5,
        failures,
        warning: {
          code: 'appearance-preference-hydration-partial',
          recovery: 'reset-preferences',
        },
      }),
    );

    await expect(firstValueFrom(adapter.hydratePreferences())).resolves.toEqual(
      {
        kind: 'ready',
        settlements: [
          {
            producer: 'preference-hydration',
            stage: 'preference-hydration',
            status: 'degraded',
            diagnostic: { code: 'preference-hydration-degraded' },
          },
        ],
      },
    );
    const problem = health.problems()[0]!;
    expect(problem).toMatchObject({
      capability: 'preferences',
      operation: 'hydrate-appearance',
      code: 'appearance-preference-hydration-partial',
    });
    await expect(
      firstValueFrom(health.recover(problem).pipe(toArray())),
    ).resolves.toEqual([{ kind: 'pending' }, { kind: 'success' }]);
    expect(appearanceRecover).toHaveBeenCalledWith(failures);
  });

  it('keeps a rejected badge probe as scoped optional health', async () => {
    const operations = Object.fromEntries(
      HOST_OPERATIONS.map((operation) => [
        operation,
        operation === 'badge'
          ? {
              kind: 'unavailable',
              reason: 'host-rejected',
              diagnostic: { code: 'badge-probe-timeout' },
            }
          : { kind: 'supported' },
      ]),
    ) as HostCapabilityManifest['operations'];
    const negotiation = firstValueFrom(adapter.negotiateHost());

    hostManifest.next({ protocolVersion: 1, operations });
    hostManifest.complete();

    await expect(negotiation).resolves.toEqual({ kind: 'ready' });
    await expect(
      firstValueFrom(adapter.establishSessionCapabilities()),
    ).resolves.toMatchObject({ kind: 'ready' });
    expect(health.problems()).toEqual([
      expect.objectContaining({
        capability: 'badge',
        operation: 'support',
        code: 'badge-support-unavailable',
      }),
    ]);
  });

  it('accepts unsupported optional host operations', async () => {
    const operations = Object.fromEntries(
      HOST_OPERATIONS.map((operation) => [
        operation,
        { kind: 'unavailable', reason: 'not-supported' },
      ]),
    ) as HostCapabilityManifest['operations'];
    const negotiation = firstValueFrom(adapter.negotiateHost());
    hostManifest.next({ protocolVersion: 1, operations });
    hostManifest.complete();
    await expect(negotiation).resolves.toEqual({ kind: 'ready' });
  });

  it('blocks with a retry when the host rejected the whole negotiation', async () => {
    const negotiation = firstValueFrom(adapter.negotiateHost());
    hostManifest.next(
      unavailableHostManifest('host-rejected', {
        code: 'electron-negotiation-failed',
      }),
    );
    hostManifest.complete();

    await expect(negotiation).resolves.toEqual({
      kind: 'blocked',
      recovery: 'retry-startup',
      diagnostic: { code: 'host-negotiation-failed' },
    });
  });

  it('blocks when the required host contract cannot be established', async () => {
    const negotiation = firstValueFrom(adapter.negotiateHost());
    hostManifest.error(new Error('bridge unavailable'));

    await expect(negotiation).resolves.toEqual({
      kind: 'blocked',
      recovery: 'retry-startup',
      diagnostic: { code: 'host-negotiation-failed' },
    });
  });

  it.each([
    ['held', { kind: 'held' }],
    ['not-required', { kind: 'held' }],
    ['waiting', { kind: 'waiting' }],
    ['unavailable', { kind: 'unavailable' }],
  ] as const)(
    'reports a %s session lock to startup',
    async (acquisition, outcome) => {
      acquireLock.mockReturnValueOnce(of(acquisition));

      await expect(
        firstValueFrom(adapter.acquireSessionLock()),
      ).resolves.toEqual(outcome);
    },
  );

  it('reports a failing session lock as unavailable, never as held', async () => {
    acquireLock.mockReturnValueOnce(throwError(() => new Error('locks broke')));

    await expect(firstValueFrom(adapter.acquireSessionLock())).resolves.toEqual(
      { kind: 'unavailable' },
    );
  });

  it('applies the saved appearance once before a browser tab asks for the lock', async () => {
    const order: string[] = [];
    applySavedAppearance.mockImplementation(() => {
      order.push('appearance');
      return of(undefined);
    });
    acquireLock.mockImplementation(() => {
      order.push('lock');
      return of('waiting' as const);
    });

    await expect(firstValueFrom(adapter.acquireSessionLock())).resolves.toEqual(
      { kind: 'waiting' },
    );
    await firstValueFrom(adapter.acquireSessionLock());

    expect(order).toEqual(['appearance', 'lock', 'lock']);
  });

  it('leaves the appearance to hydration where no lock is required', async () => {
    const nativeAdapter = createEnvironmentInjector(
      [
        TrinityApplicationRuntimeAdapter,
        { provide: SESSION_LOCK_REQUIRED, useValue: false },
      ],
      TestBed.inject(EnvironmentInjector),
    ).get(TrinityApplicationRuntimeAdapter);
    acquireLock.mockReturnValueOnce(of('not-required'));

    await expect(
      firstValueFrom(nativeAdapter.acquireSessionLock()),
    ).resolves.toEqual({ kind: 'held' });
    expect(applySavedAppearance).not.toHaveBeenCalled();
  });

  it('still asks for the lock when the saved appearance fails', async () => {
    applySavedAppearance.mockReturnValueOnce(
      throwError(() => new Error('appearance broke')),
    );

    await expect(firstValueFrom(adapter.acquireSessionLock())).resolves.toEqual(
      { kind: 'held' },
    );
  });

  it('asks for the lock without waiting forever on the saved appearance', async () => {
    vi.useFakeTimers(TIMERS);
    applySavedAppearance.mockReturnValueOnce(NEVER);
    let outcome: unknown = null;
    adapter.acquireSessionLock().subscribe((value) => (outcome = value));

    await vi.advanceTimersByTimeAsync(100);
    expect(outcome).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(outcome).toEqual({ kind: 'held' });
  });

  it('continues startup when the waiting tab is granted the session lock', async () => {
    const granted = firstValueFrom(adapter.awaitSessionLock());

    lockGranted.next();

    await expect(granted).resolves.toBeUndefined();
  });

  it('settles ordering health and persistence independently', async () => {
    hydrateOrder.mockReturnValueOnce(
      of({
        kind: 'partial',
        accounts: [
          {
            accountId: '@active:example.org',
            kind: 'defaulted',
            diagnostic: { code: 'room-order-storage-unavailable' },
          },
        ],
      }),
    );
    requestPersistence.mockReturnValueOnce(of(false));

    await expect(
      firstValueFrom(adapter.establishSessionCapabilities()),
    ).resolves.toMatchObject({
      kind: 'ready',
      settlements: [
        expect.objectContaining({
          producer: 'room-order',
          status: 'degraded',
          diagnostic: { code: 'room-order-hydration-degraded' },
        }),
        expect.objectContaining({
          producer: 'browser-storage-persistence',
          status: 'degraded',
          diagnostic: { code: 'storage-persistence-denied' },
        }),
      ],
    });
    expect(hydrateOrder).toHaveBeenCalledOnce();
    expect(requestPersistence).toHaveBeenCalledOnce();
    expect(
      health
        .problems()
        .find((problem) => problem.capability === 'room-library'),
    ).toMatchObject({
      operation: 'hydrate-order',
      code: 'room-order-storage-unavailable',
    });
    expect(
      health.problems().find((problem) => problem.capability === 'storage'),
    ).toMatchObject({
      operation: 'persistence',
      code: 'storage-persistence-denied',
    });
  });

  it('neither asks for nor warns about persistent storage where the host never offers it', async () => {
    persistenceOffered.mockReturnValue(false);

    await expect(
      firstValueFrom(adapter.establishSessionCapabilities()),
    ).resolves.toMatchObject({
      kind: 'ready',
      settlements: [
        expect.objectContaining({ producer: 'room-order', status: 'ready' }),
        expect.objectContaining({
          producer: 'browser-storage-persistence',
          status: 'ready',
        }),
      ],
    });
    expect(requestPersistence).not.toHaveBeenCalled();
    expect(
      health.health().find((entry) => entry.capability === 'storage'),
    ).toMatchObject({
      condition: 'not-applicable',
      demanded: false,
      code: 'storage-persistence-not-offered',
    });
    expect(
      health.problems().find((problem) => problem.capability === 'storage'),
    ).toBeUndefined();
  });

  it('warns when the device is low on space without degrading startup', async () => {
    spaceLow.mockResolvedValueOnce(true);

    await expect(
      firstValueFrom(adapter.establishSessionCapabilities()),
    ).resolves.toEqual({
      kind: 'ready',
      settlements: [
        expect.objectContaining({ producer: 'room-order', status: 'ready' }),
        expect.objectContaining({
          producer: 'browser-storage-persistence',
          status: 'ready',
        }),
      ],
    });
    const problem = health
      .problems()
      .find(
        ({ capability, operation }) =>
          capability === 'storage' && operation === 'space',
      );
    expect(problem).toMatchObject({
      condition: 'degraded',
      code: 'storage-space-low',
    });

    spaceLow.mockResolvedValueOnce(false);
    await expect(
      firstValueFrom(health.recover(problem!).pipe(toArray())),
    ).resolves.toEqual([{ kind: 'pending' }, { kind: 'success' }]);
    expect(
      health.health().find(({ operation }) => operation === 'space'),
    ).toMatchObject({ condition: 'available', code: 'storage-space-ready' });
  });

  it('reports enough space as available', async () => {
    await firstValueFrom(adapter.establishSessionCapabilities());

    expect(spaceLow).toHaveBeenCalledOnce();
    expect(
      health.health().find(({ operation }) => operation === 'space'),
    ).toMatchObject({
      capability: 'storage',
      condition: 'available',
      code: 'storage-space-ready',
    });
  });

  it('reports nothing about space when the estimate never answers', async () => {
    vi.useFakeTimers();
    spaceLow.mockReturnValueOnce(new Promise<boolean>(() => undefined));
    const outcome = firstValueFrom(adapter.establishSessionCapabilities());

    await vi.advanceTimersByTimeAsync(
      APPLICATION_STARTUP_PRODUCER_POLICIES['browser-storage-persistence']
        .budgetMs,
    );

    await expect(outcome).resolves.toMatchObject({ kind: 'ready' });
    expect(
      health.health().find(({ operation }) => operation === 'space'),
    ).toBeUndefined();
  });

  it('bounds unresponsive optional startup siblings with exact identities', async () => {
    vi.useFakeTimers();
    hydrateOrder.mockReturnValueOnce(NEVER);
    requestPersistence.mockReturnValueOnce(NEVER);
    const outcome = firstValueFrom(adapter.establishSessionCapabilities());

    await vi.advanceTimersByTimeAsync(
      APPLICATION_STARTUP_PRODUCER_POLICIES['room-order'].budgetMs,
    );

    await expect(outcome).resolves.toMatchObject({
      kind: 'ready',
      settlements: [
        expect.objectContaining({
          producer: 'room-order',
          status: 'degraded',
          diagnostic: { code: 'room-order-hydration-degraded' },
        }),
        expect.objectContaining({
          producer: 'browser-storage-persistence',
          status: 'degraded',
          diagnostic: { code: 'storage-persistence-timeout' },
        }),
      ],
    });
  });

  it('keeps the initial update check out of pre-readiness capabilities', async () => {
    updateCheck.mockReturnValueOnce(
      of({
        kind: 'rejected',
        diagnostic: { code: 'host-update-failed' },
      }),
    );
    const establishment = adapter.establishSessionCapabilities();

    expect(updateCheck).not.toHaveBeenCalled();
    await expect(firstValueFrom(establishment)).resolves.toMatchObject({
      kind: 'ready',
    });
    expect(updateCheck).not.toHaveBeenCalled();
  });

  it('reports an inactive Account that fails after the start settled', async () => {
    restoreAccounts.mockReturnValueOnce(
      of({
        kind: 'restored',
        activeAccountId: '@active:example.org',
        accounts: [
          { kind: 'ready', accountId: '@active:example.org', role: 'active' },
        ],
      }),
    );
    await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
      kind: 'ready',
    });
    expect(health.problems()).toEqual([]);

    lateInactiveOutcomes.next({
      kind: 'timed-out',
      accountId: '@late:example.org',
      role: 'inactive',
    });

    expect(health.problems()[0]).toMatchObject({
      capability: 'accounts',
      operation: 'restore',
      code: 'account-restoration-timeout',
    });
  });

  it('maps partial and required Account outcomes without leaking account ids', async () => {
    restoreAccounts.mockReturnValueOnce(
      of({
        kind: 'restored-with-inactive-failures',
        activeAccountId: '@active:example.org',
        accounts: [
          {
            kind: 'ready',
            accountId: '@active:example.org',
            role: 'active',
          },
          {
            kind: 'failed',
            failure: 'transient-network',
            accountId: '@private:example.org',
            role: 'inactive',
          },
        ],
      }),
    );
    await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
      kind: 'ready',
    });
    const problem = health.problems()[0]!;
    expect(problem).toMatchObject({
      capability: 'accounts',
      operation: 'restore',
      code: 'account-restore-transient-network',
    });
    expect(
      JSON.stringify(health.diagnostics('startup', 1, '0.1.0', 'web')),
    ).not.toContain('@private:example.org');

    retryInactiveAccount.mockReturnValueOnce(
      of({
        kind: 'ready',
        accountId: '@private:example.org',
        role: 'inactive',
      }),
    );
    await expect(
      firstValueFrom(health.recover(problem).pipe(toArray())),
    ).resolves.toEqual([{ kind: 'pending' }, { kind: 'success' }]);
    expect(retryInactiveAccount).toHaveBeenCalledWith('@private:example.org');

    restoreAccounts.mockReturnValueOnce(
      of({
        kind: 'active-account-unavailable',
        activeAccountId: '@secret:example.org',
        accounts: [],
      }),
    );
    const blocked = await firstValueFrom(adapter.restoreAccounts());
    expect(blocked).toEqual({
      kind: 'blocked',
      recovery: 'reauthenticate',
      diagnostic: { code: 'active-account-unavailable' },
    });
    expect(JSON.stringify(blocked)).not.toContain('@secret:example.org');

    activeAccountId.set(null);
    await firstValueFrom(adapter.recover('reauthenticate'));
    expect(signOutAccount).toHaveBeenCalledWith('@secret:example.org');

    // An unavailable keychain is an outage: offer a retry, never Account removal.
    restoreAccounts.mockReturnValueOnce(
      of({
        kind: 'active-account-unavailable',
        activeAccountId: '@secret:example.org',
        accounts: [
          {
            kind: 'failed',
            failure: 'secure-storage-unavailable',
            accountId: '@secret:example.org',
            role: 'active',
          },
        ],
      }),
    );
    // Removal stays reachable as a confirmed second choice: a key that is truly gone but
    // reads as unavailable would otherwise trap the user in retries.
    await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
      kind: 'blocked',
      recovery: 'retry-startup',
      secondaryRecovery: 'reauthenticate',
      diagnostic: { code: 'account-secure-storage-unavailable' },
    });
  });

  describe('a saved-data read that failed at startup', () => {
    it('offers a retry before erasing when the saved accounts cannot be read', async () => {
      restoreAccounts.mockReturnValueOnce(
        of<AccountRestoreResult>({
          kind: 'local-state-unavailable',
          accounts: [],
        }),
      );

      await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
        kind: 'blocked',
        recovery: 'retry-startup',
        secondaryRecovery: 'reset-installation',
        diagnostic: { code: 'account-local-state-unavailable' },
      });
    });

    it('offers a retry before removal when the active account cannot be read', async () => {
      restoreAccounts.mockReturnValueOnce(
        of<AccountRestoreResult>({
          kind: 'active-account-unavailable',
          activeAccountId: '@me:hs',
          accounts: [
            {
              kind: 'failed',
              failure: 'corrupt-local-state',
              accountId: '@me:hs',
              role: 'active',
            },
          ],
        }),
      );

      await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
        kind: 'blocked',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-local-state-unavailable' },
      });
    });

    it('offers a retry before removal when the native key store cannot be opened right now', async () => {
      restoreAccounts.mockReturnValueOnce(
        of<AccountRestoreResult>({
          kind: 'active-account-unavailable',
          activeAccountId: '@me:hs',
          accounts: [
            {
              kind: 'failed',
              failure: 'crypto-store-unavailable',
              accountId: '@me:hs',
              role: 'active',
            },
          ],
        }),
      );

      await expect(firstValueFrom(adapter.restoreAccounts())).resolves.toEqual({
        kind: 'blocked',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-local-state-unavailable' },
      });
    });
  });

  describe('an active account that cannot start', () => {
    function restored(
      account:
        | { readonly kind: 'reauthentication-required' }
        | {
            readonly kind: 'failed';
            readonly failure: 'crypto-store-key-lost';
          },
    ) {
      restoreAccounts.mockReturnValueOnce(
        of<AccountRestoreResult>({
          kind: 'active-account-unavailable',
          activeAccountId: '@me:hs',
          accounts: [{ ...account, accountId: '@me:hs', role: 'active' }],
        }),
      );
      return firstValueFrom(adapter.restoreAccounts());
    }
    const MUST_SIGN_IN = { kind: 'reauthentication-required' } as const;
    const REMOVAL_BLOCKER = {
      kind: 'blocked',
      recovery: 'reauthenticate',
      diagnostic: { code: 'active-account-unavailable' },
    };

    it('opens routed content for an OAuth account that must sign in again', async () => {
      const matrix = TestBed.inject(MatrixClientService);
      matrix.requireReauthentication('@other:hs', true);
      matrix.requireReauthentication('@me:hs', true);

      await expect(restored(MUST_SIGN_IN)).resolves.toEqual({
        kind: 'ready',
      });
    });

    it('keeps the removal blocker for a password account', async () => {
      await expect(restored(MUST_SIGN_IN)).resolves.toEqual(REMOVAL_BLOCKER);
    });

    it('keeps the removal blocker for a lost store key', async () => {
      await expect(
        restored({ kind: 'failed', failure: 'crypto-store-key-lost' }),
      ).resolves.toEqual(REMOVAL_BLOCKER);
    });

    it('keeps the removal blocker when only another account must sign in again', async () => {
      TestBed.inject(MatrixClientService).requireReauthentication(
        '@other:hs',
        true,
      );

      await expect(restored(MUST_SIGN_IN)).resolves.toEqual(REMOVAL_BLOCKER);
    });
  });

  it('falls back to a safe root before blocking Workspace restoration', async () => {
    initialNavigation.mockImplementationOnce(() => {
      events.next(new NavigationError(1, '/rooms', new Error('offline')));
    });
    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(health.incidents()).toContainEqual(
      expect.objectContaining({
        capability: 'workspace',
        operation: 'routing',
        code: 'workspace-safe-root-fallback',
      }),
    );
    expect(navigateByUrl).toHaveBeenNthCalledWith(1, '/', {
      replaceUrl: true,
      onSameUrlNavigation: 'reload',
    });

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });

    navigateByUrl
      .mockRejectedValueOnce(new Error('router rejected'))
      .mockResolvedValueOnce(false);
    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'blocked',
      recovery: 'retry-startup',
      diagnostic: { code: 'workspace-navigation-failed' },
    });

    expect(initialNavigation).toHaveBeenCalledOnce();
    expect(navigateByUrl).toHaveBeenCalledTimes(4);
    expect(navigateByUrl).toHaveBeenNthCalledWith(2, '/rooms', {
      replaceUrl: true,
      onSameUrlNavigation: 'reload',
    });
    expect(navigateByUrl).toHaveBeenNthCalledWith(3, '/rooms', {
      replaceUrl: true,
      onSameUrlNavigation: 'reload',
    });
    expect(navigateByUrl).toHaveBeenNthCalledWith(4, '/', {
      replaceUrl: true,
      onSameUrlNavigation: 'reload',
    });
  });

  it('reports a superseded Workspace restoration as failed even when its navigation lands', async () => {
    initialNavigation.mockImplementationOnce(() => {
      events.next(new NavigationError(1, '/rooms', new Error('offline')));
    });
    await firstValueFrom(adapter.restoreWorkspace());
    let land!: (navigated: boolean) => void;
    navigateByUrl.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (land = resolve)),
    );
    const superseded = firstValueFrom(adapter.restoreWorkspace());

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    land(true);

    await expect(superseded).resolves.toEqual({
      kind: 'blocked',
      recovery: 'retry-startup',
      diagnostic: { code: 'workspace-navigation-failed' },
    });
  });

  it('bounds an unresponsive saved destination before trying the safe root', async () => {
    vi.useFakeTimers();
    const restoration = firstValueFrom(adapter.restoreWorkspace());

    await vi.advanceTimersByTimeAsync(
      APPLICATION_STARTUP_PRODUCER_POLICIES.workspace.attemptBudgetMs,
    );

    await expect(restoration).resolves.toEqual({
      kind: 'ready',
    });
    expect(navigateByUrl).toHaveBeenCalledWith('/', {
      replaceUrl: true,
      onSameUrlNavigation: 'reload',
    });
  });

  it('executes typed recovery commands before startup is retried', async () => {
    await expect(
      firstValueFrom(adapter.recover('reauthenticate')),
    ).resolves.toEqual({ kind: 'ready' });
    expect(signOutAccount).toHaveBeenCalledWith('@active:example.org');

    await expect(
      firstValueFrom(adapter.recover('reset-preferences')),
    ).resolves.toEqual({ kind: 'ready' });
    expect(resetPreferences).toHaveBeenCalledOnce();

    await expect(
      firstValueFrom(adapter.recover('reset-installation')),
    ).resolves.toEqual({ kind: 'ready' });
    expect(resetInstallation).toHaveBeenCalledOnce();
  });

  it('does not turn partial or uncertain destructive cleanup into recovery success', async () => {
    signOutAccount.mockReturnValueOnce(
      of({
        kind: 'partial-cleanup',
        accountId: '@active:example.org',
        activeAccountId: null,
        remainingAccountIds: [],
        issues: [{ scope: 'matrix-session', recovery: 'retry-sign-out' }],
      }),
    );
    await expect(
      firstValueFrom(adapter.recover('reauthenticate')),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'partial-cleanup',
      cleanup: {
        issues: [{ scope: 'matrix-session', recovery: 'retry-sign-out' }],
      },
    });

    resetInstallation.mockReturnValueOnce(
      of({
        kind: 'uncertain-cleanup',
        issues: [],
        pending: [{ scope: 'indexed-db', recovery: 'restart-application' }],
      }),
    );
    await expect(
      firstValueFrom(adapter.recover('reset-installation')),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'cleanup-in-progress',
      cleanup: {
        issues: [],
        pending: [{ scope: 'indexed-db', recovery: 'restart-application' }],
      },
    });
  });

  it('retries only the outstanding entries from a partial preference reset', async () => {
    resetPreferences.mockReturnValueOnce(
      of({
        kind: 'partial',
        attempt: 41,
        entries: [
          { entry: 'appearance.theme', status: 'completed' },
          {
            entry: 'privacy.readReceipts',
            status: 'failed',
            diagnostic: { code: 'config-reset-entry-failed' },
          },
        ],
      }),
    );

    await expect(
      firstValueFrom(adapter.recover('reset-preferences')),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'recovery-failed' });
    await expect(
      firstValueFrom(adapter.recover('reset-preferences')),
    ).resolves.toEqual({ kind: 'ready' });

    expect(resetPreferences).toHaveBeenCalledOnce();
    expect(retryResetPreferences).toHaveBeenCalledWith(41);
  });

  it('owns every concrete session stream across teardown and restart', () => {
    const events: unknown[] = [];
    const readiness = new Subject<void>();
    const first = adapter
      .runSession(readiness)
      .subscribe((value) => events.push(value));
    TestBed.tick();

    expect(roomLibrarySession.observed).toBe(true);
    expect(trustSession.observed).toBe(true);
    expect(identitySession.observed).toBe(true);
    expect([
      badgeSession.observed,
      notificationSession.observed,
      focusSession.observed,
      routedSession.observed,
      surfaceSession.observed,
      orderSession.observed,
      deepLinks.observed,
      backIntents.observed,
      versionUpdates.observed,
      unrecoverable.observed,
    ]).toEqual(Array(10).fill(false));
    roomLibrarySession.next({ kind: 'prepared' });
    trustSession.next({ kind: 'prepared' });
    identitySession.next({ kind: 'prepared' });
    expect(events).toEqual([{ kind: 'prepared' }]);
    readiness.next();
    readiness.complete();
    TestBed.tick();
    expect([
      badgeSession.observed,
      notificationSession.observed,
      focusSession.observed,
      routedSession.observed,
      surfaceSession.observed,
      orderSession.observed,
      deepLinks.observed,
      backIntents.observed,
      versionUpdates.observed,
      unrecoverable.observed,
    ]).toEqual(Array(10).fill(true));
    expect(setHistoryGesturesEnabled).toHaveBeenCalled();

    badgeSession.next({
      kind: 'rejected',
      diagnostic: { code: 'badge-write-rejected' },
    });
    expect(events).toEqual([{ kind: 'prepared' }]);
    expect(health.incidents()).toEqual([
      expect.objectContaining({
        capability: 'badge',
        operation: 'write',
        code: 'badge-write-failed',
      }),
    ]);

    first.unsubscribe();
    expect(roomLibrarySession.observed).toBe(false);
    expect(trustSession.observed).toBe(false);
    expect(identitySession.observed).toBe(false);
    expect([
      badgeSession.observed,
      notificationSession.observed,
      focusSession.observed,
      routedSession.observed,
      surfaceSession.observed,
      orderSession.observed,
      deepLinks.observed,
      backIntents.observed,
      versionUpdates.observed,
      unrecoverable.observed,
    ]).toEqual(Array(10).fill(false));
    const gestureCalls = setHistoryGesturesEnabled.mock.calls.length;
    dialogOpen.set(true);
    TestBed.tick();
    expect(setHistoryGesturesEnabled).toHaveBeenCalledTimes(gestureCalls);

    const secondReadiness = new Subject<void>();
    const second = adapter.runSession(secondReadiness).subscribe();
    roomLibrarySession.next({ kind: 'prepared' });
    trustSession.next({ kind: 'prepared' });
    identitySession.next({ kind: 'prepared' });
    secondReadiness.next();
    TestBed.tick();
    expect(badgeSession.observed).toBe(true);
    expect(notificationSession.observed).toBe(true);
    expect(orderSession.observed).toBe(true);
    second.unsubscribe();
    expect(badgeSession.observed).toBe(false);
    expect(notificationSession.observed).toBe(false);
    expect(orderSession.observed).toBe(false);
  });

  // Accounts publishes each new-device fact once, without replay. The sign-in page opens
  // only after the session stage (initial navigation waits for Workspace restoration),
  // so the check must be listening from the session's start, not from readiness.
  it('records new-device sign-ins from before the session is ready until it ends', () => {
    const facts = new Subject<NewDeviceEstablishment>();
    ngMocks.stub(TestBed.inject(AccountRuntimeService), {
      newDevices: facts.asObservable(),
    });
    const require = vi
      .spyOn(TestBed.inject(TrustDeviceConfirmationService), 'require')
      .mockReturnValue(of(undefined));
    const readiness = new Subject<void>();
    const lifetime = adapter.runSession(readiness).subscribe();

    // A first sign-in, from the sign-in page shown before the session is live.
    facts.next({ accountId: '@first:example.org', deviceId: 'FIRST' });
    expect(require).toHaveBeenCalledWith('@first:example.org', 'FIRST');

    roomLibrarySession.next({ kind: 'prepared' });
    trustSession.next({ kind: 'prepared' });
    identitySession.next({ kind: 'prepared' });
    readiness.next();
    TestBed.tick();
    // A second Account, added while the app is open.
    facts.next({ accountId: '@second:example.org', deviceId: 'SECOND' });
    expect(require).toHaveBeenCalledWith('@second:example.org', 'SECOND');

    lifetime.unsubscribe();
    facts.next({ accountId: '@third:example.org', deviceId: 'THIRD' });
    expect(require).toHaveBeenCalledTimes(2);
  });

  it('runs the mention index for the session and releases it on teardown', () => {
    const lifetime = adapter.runPreferenceLifetime().subscribe();
    expect(mentionIndexRun.observed).toBe(true);

    lifetime.unsubscribe();
    expect(mentionIndexRun.observed).toBe(false);
  });

  it('owns Appearance effects in the post-hydration preference lifetime', () => {
    const first = adapter.runPreferenceLifetime().subscribe();
    expect(appearanceSession.observed).toBe(true);

    first.unsubscribe();
    expect(appearanceSession.observed).toBe(false);

    const second = adapter.runPreferenceLifetime().subscribe();
    expect(appearanceSession.observed).toBe(true);
    second.unsubscribe();
    expect(appearanceSession.observed).toBe(false);
  });
});

describe('TrinityApplicationRuntimeAdapter Workspace restoration with the real router', () => {
  @Component({ template: '' })
  class RoutedPage {}

  const blocked = {
    kind: 'blocked',
    recovery: 'retry-startup',
    diagnostic: { code: 'workspace-navigation-failed' },
  } as const;
  let breakGuard: boolean;
  let breakLoad: boolean;
  let allowRoot: boolean;
  const signedIn = signal(false);

  afterEach(() => vi.useRealTimers());

  function setUp(startUrl: string): {
    adapter: TrinityApplicationRuntimeAdapter;
    router: Router;
    health: CapabilityHealthService;
  } {
    breakGuard = false;
    breakLoad = false;
    allowRoot = true;
    signedIn.set(false);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'login', component: RoutedPage },
          {
            path: 'broken',
            canActivate: [() => breakLoad || inject(Router).parseUrl('/login')],
            loadComponent: () =>
              Promise.reject(new Error('chunk failed to load')),
          },
          {
            path: '',
            canActivate: [
              () => {
                if (breakGuard) throw new Error('guard failed');
                return allowRoot;
              },
              authGuard,
            ],
            component: RoutedPage,
          },
        ]),
        provideLocationMocks(),
        MockProvider(AccountRuntimeService, {
          hasActiveAccount: signedIn.asReadonly(),
          state: signal<AccountRuntimeState>({
            phase: 'settled',
            result: { kind: 'no-accounts', accounts: [] },
          }).asReadonly(),
        }),
        MockProvider(MatrixClientService, {
          reauthTargets: signal<readonly string[]>([]).asReadonly(),
        }),
        ...[
          HostCapabilitiesService,
          TrinityApplicationSessionAdapter,
          DraftStoreService,
          RetiredPushGatewayCleanup,
          RetiredDiagnosticLogCleanup,
          AppConfigService,
          StoragePersistenceService,
          AccountStartupHealthService,
          PreferenceStartupHealthService,
          PreferenceEffectHealthService,
          MentionIndexService,
          RoomOrderHealthService,
          TrinityPreferenceStartupSources,
          HostSessionHealthService,
          SessionLockService,
          AppearanceEffects,
        ].map((service: Type<unknown>) => MockProvider(service)),
        { provide: SESSION_LOCK_REQUIRED, useValue: false },
      ],
    });
    TestBed.inject(Location).go(startUrl);
    return {
      adapter: TestBed.inject(TrinityApplicationRuntimeAdapter),
      router: TestBed.inject(Router),
      health: TestBed.inject(CapabilityHealthService),
    };
  }

  it('ends a first start with no account on the sign-in page', async () => {
    const { adapter, router } = setUp('/');

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/login');
  });

  it('ends a retried start with no account on the sign-in page', async () => {
    const { adapter, router, health } = setUp('/');
    await firstValueFrom(adapter.restoreWorkspace());

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/login');
    expect(health.incidents()).toEqual([]);
  });

  it('retries a start that was already on the sign-in page', async () => {
    const { adapter, router } = setUp('/login');
    await firstValueFrom(adapter.restoreWorkspace());

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/login');
  });

  it('keeps the page the user moved to when a start is retried after it was ready', async () => {
    const { adapter, router } = setUp('/login');
    await firstValueFrom(adapter.restoreWorkspace());
    signedIn.set(true);
    await router.navigateByUrl('/');

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/');
  });

  it('keeps that page on a second retry too', async () => {
    const { adapter, router } = setUp('/login');
    await firstValueFrom(adapter.restoreWorkspace());
    signedIn.set(true);
    await router.navigateByUrl('/');
    await firstValueFrom(adapter.restoreWorkspace());

    await firstValueFrom(adapter.restoreWorkspace());

    expect(router.url).toBe('/');
  });

  it('does not keep a page for a user who has since been signed out', async () => {
    const { adapter, router } = setUp('/login');
    await firstValueFrom(adapter.restoreWorkspace());
    signedIn.set(true);
    await router.navigateByUrl('/');
    await firstValueFrom(adapter.restoreWorkspace());
    signedIn.set(false);

    await firstValueFrom(adapter.restoreWorkspace());

    expect(router.url).toBe('/login');
  });

  it('still blocks a retry whose guard throws on every Workspace route', async () => {
    const { adapter } = setUp('/');
    await firstValueFrom(adapter.restoreWorkspace());
    breakGuard = true;

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual(
      blocked,
    );
  });

  it('falls back to the safe root when a retried route fails to load', async () => {
    const { adapter, router, health } = setUp('/broken');
    await firstValueFrom(adapter.restoreWorkspace());
    breakLoad = true;

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/login');
    expect(health.incidents()).toContainEqual(
      expect.objectContaining({ code: 'workspace-safe-root-fallback' }),
    );
  });

  it('does not report a retry ready while a guard still refuses the Workspace', async () => {
    vi.useFakeTimers();
    const { adapter, router } = setUp('/');
    allowRoot = false;
    const first = firstValueFrom(adapter.restoreWorkspace());
    await vi.advanceTimersByTimeAsync(
      APPLICATION_STARTUP_PRODUCER_POLICIES.workspace.attemptBudgetMs,
    );
    await expect(first).resolves.toEqual(blocked);

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual(
      blocked,
    );
    expect(router.routerState.snapshot.root.firstChild).toBeNull();
  });

  it('activates the Workspace when a retry finds the guard now allows it', async () => {
    vi.useFakeTimers();
    const { adapter, router } = setUp('/');
    signedIn.set(true);
    allowRoot = false;
    const first = firstValueFrom(adapter.restoreWorkspace());
    await vi.advanceTimersByTimeAsync(
      APPLICATION_STARTUP_PRODUCER_POLICIES.workspace.attemptBudgetMs,
    );
    await expect(first).resolves.toEqual(blocked);
    allowRoot = true;

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.routerState.snapshot.root.firstChild?.component).toBe(
      RoutedPage,
    );
  });

  it('keeps the activated Workspace when a signed-in retry reloads the URL it shows', async () => {
    const { adapter, router, health } = setUp('/');
    signedIn.set(true);
    await firstValueFrom(adapter.restoreWorkspace());
    const shown = router.routerState.root.firstChild;
    expect(shown?.component).toBe(RoutedPage);

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/');
    expect(router.routerState.root.firstChild).toBe(shown);
    expect(health.incidents()).toEqual([]);
  });
});
