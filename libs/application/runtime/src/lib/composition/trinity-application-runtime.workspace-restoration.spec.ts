import { Location } from '@angular/common';
import { Component, inject, signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { Router, provideRouter } from '@angular/router';
import { authGuard } from '../auth.guard';
import { CapabilityHealthService } from '../capability-health.service';
import { AppearanceEffects } from '@trinity/application/appearance';
import {
  AccountRuntimeService,
  type AccountRuntimeState,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  MentionIndexService,
  RetiredPushGatewayCleanup,
} from '@trinity/data-access/notifications';
import {
  AppConfigService,
  DraftStoreService,
  RetiredDiagnosticLogCleanup,
  SESSION_LOCK_REQUIRED,
  SessionLockService,
  StoragePersistenceService,
} from '@trinity/platform-native';
import { HostCapabilitiesService } from '@trinity/runtime/host';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TrinityApplicationRuntimeAdapter } from './trinity-application-runtime.adapter';
import { APPLICATION_STARTUP_PRODUCER_POLICIES } from '../application-startup.policy';
import { TrinityApplicationSessionAdapter } from './trinity-application-session.adapter';
import { AccountStartupHealthService } from './account-startup-health.service';
import { PreferenceStartupHealthService } from './preference-startup-health.service';
import { PreferenceEffectHealthService } from './preference-effect-health.service';
import { RoomOrderHealthService } from './room-order-health.service';
import { TrinityPreferenceStartupSources } from './trinity-preference-startup-sources';
import { HostSessionHealthService } from './host-session-health.service';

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
          activeRestartFailed: signal(false).asReadonly(),
          state: signal<AccountRuntimeState>({
            phase: 'settled',
            result: { kind: 'no-accounts', accounts: [] },
          }).asReadonly(),
        }),
        MockProvider(MatrixClientService, {
          reauthTargets: signal<readonly string[]>([]).asReadonly(),
          restarting: signal<ReadonlySet<string>>(new Set()).asReadonly(),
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

  it('opens the page a history step reached before the first start', async () => {
    const { adapter, router, health } = setUp('/login');
    signedIn.set(true);
    await router.navigateByUrl('/');

    await expect(firstValueFrom(adapter.restoreWorkspace())).resolves.toEqual({
      kind: 'ready',
    });
    expect(router.url).toBe('/');
    expect(health.incidents()).toEqual([]);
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
