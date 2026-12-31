import {
  ApplicationRef,
  Component,
  computed,
  signal,
  type WritableSignal,
} from '@angular/core';
import { DeferBlockState, TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceBackService,
  WorkspaceNavigationService,
  type WorkspaceNavigationOutcome,
} from '@trinity/application/workspace';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideRouter, Router, type Routes } from '@angular/router';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { AppLockService } from '@trinity/data-access/app-lock';
import { CallService, type ActiveCall } from '@trinity/data-access/calls';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import {
  TrustService,
  TrustVerificationRequestsService,
  type WaitingVerification,
  TrustVerificationService,
  type TrustStatus,
} from '@trinity/data-access/trust';
import {
  AppRestartService,
  BUG_REPORT_LAUNCHER,
  BUILD_INFO,
  SessionLockService,
  type SessionLockState,
} from '@trinity/platform-native';
import {
  HostLockIntegrationService,
  NO_USER_PRESENCE,
} from '@trinity/runtime/host';
import { LocaleService } from '@trinity/runtime/i18n';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import {
  desktopBridgeFixture,
  render,
  screen,
  TIMERS,
  within,
} from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { EMPTY, NEVER, Observable, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ApplicationRecoveryOutcome,
  ApplicationRuntimeState,
  ApplicationStartupStage,
} from '../application-runtime.models';
import { ApplicationRuntimeService } from '../application-runtime.service';
import { SystemStatusVisibilityService } from '../system-status-visibility.service';
import { CapabilityHealthService } from '../capability-health.service';
import { healthFact } from '../testing/capability-health.fixture';
import {
  ApplicationRootComponent,
  STARTUP_STALL_NOTICE_MS,
} from './application-root.component';
import { TrinityApplicationSessionAdapter } from '../composition/trinity-application-session.adapter';
import { AppLockLifecycleBinding } from '../composition/app-lock-lifecycle.binding';

@Component({
  standalone: true,
  template: '<p>probe</p>',
})
class RouteProbeComponent {}

@Component({ template: '<p>Probe dialog</p>' })
class ProbeDialogComponent {}

/** Run the root's effects, then render what the overlay container now holds. */
function settle(fixture: { detectChanges(): void }): void {
  fixture.detectChanges();
  TestBed.inject(ApplicationRef).tick();
}

const READY: ApplicationRuntimeState = {
  phase: 'ready',
  attempt: 1,
  settlements: [],
};

function reportLimited(health: CapabilityHealthService): void {
  health.report(
    healthFact({
      capability: 'accounts',
      operation: 'restore',
      context: Symbol('account'),
      code: 'account-restore-transient-network',
    }),
    () => of({ kind: 'success' as const }),
  );
}

function blocked(
  failure: Extract<ApplicationRuntimeState, { phase: 'blocked' }>['failure'],
  attempt = 1,
): ApplicationRuntimeState {
  return { phase: 'blocked', attempt, failure, settlements: [] };
}

/** Press `trigger` and wait for the System status surface, whose chunk loads on first open. */
async function openSystemStatusFrom(
  trigger: HTMLElement,
  fixture: { detectChanges(): void },
): Promise<void> {
  trigger.click();
  await vi.waitFor(() => {
    settle(fixture);
    expect(screen.getByTestId('system-status')).toBeTruthy();
  });
}

/** Open System status through the entry button the capability banner and startup screens share. */
function openSystemStatus(fixture: {
  nativeElement: HTMLElement;
  detectChanges(): void;
}): Promise<void> {
  return openSystemStatusFrom(
    [...fixture.nativeElement.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('System status'),
    )!,
    fixture,
  );
}

describe('ApplicationRootComponent', () => {
  beforeAll(() => {
    // jsdom has no top layer; record App lock's modal as an open attribute.
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function setup(
    initial: ApplicationRuntimeState,
    routes: Routes = [],
    lock: SessionLockState = 'held',
    lockedInput: boolean | WritableSignal<boolean> = false,
    hasActiveAccount = false,
    call: ActiveCall | null = null,
  ) {
    const locked =
      typeof lockedInput === 'boolean' ? signal(lockedInput) : lockedInput;
    const state = signal(initial);
    const trust = signal<TrustStatus>('ready');
    const recover = vi.fn<() => Observable<ApplicationRecoveryOutcome>>(() =>
      of({ kind: 'accepted' }),
    );
    const prompt = vi.fn(() => of<string | null>(null));
    const confirm = vi.fn((_options: object) => of<boolean>(true));
    const showToast = vi.fn();
    const waiting = signal<WaitingVerification | null>(null);
    const openReport = vi.fn();
    const lockState = signal<SessionLockState>(lock);
    const requestHandover = vi.fn();
    let lockLifetimeStarted = 0;
    let localeServiceCreated = 0;
    const lockLifetime = new Observable<never>(() => {
      lockLifetimeStarted += 1;
    });
    const rendered = await render(ApplicationRootComponent, {
      providers: [
        provideRouter(routes),
        provideTrnIcons(),
        provideI18nTesting(),
        {
          provide: LocaleService,
          useFactory: () => {
            localeServiceCreated += 1;
            return {};
          },
        },
        {
          provide: WORKSPACE_SYSTEM_STATUS,
          useValue: {
            hasProblems: signal(false),
            show: vi.fn(),
          },
        },
        {
          provide: ApplicationRuntimeService,
          useValue: {
            state,
            recover,
            accountToRemove: () => '@alice:example.org',
          },
        },
        {
          provide: BUILD_INFO,
          useValue: { version: '1.2.3', commit: 'test', builtAt: '' },
        },
        { provide: BUG_REPORT_LAUNCHER, useValue: { open: openReport } },
        MockProvider(AccountIdentitiesService, {
          identityOf: (id: string) => ({
            userId: id,
            displayName: 'Alice',
            avatarMxc: null,
          }),
        }),
        MockProvider(TrustService, {
          status: trust.asReadonly(),
          recoverySetupElsewhere: signal(false).asReadonly(),
        }),
        MockProvider(TrustVerificationService, { active: signal(null) }),
        MockProvider(TrustVerificationRequestsService, {
          waiting,
          dismiss: (shown) => {
            if (shown === waiting()) waiting.set(null);
          },
        }),
        MockProvider(TrnAlertService, { prompt$: prompt, confirm$: confirm }),
        MockProvider(TrnToastService, { show: showToast }),
        MockProvider(TrinityApplicationSessionAdapter, {
          runInteractions: () => NEVER,
        }),
        MockProvider(SessionLockService, {
          state: lockState.asReadonly(),
          requestHandover,
        }),
        MockProvider(AppLockLifecycleBinding, {
          run: () => lockLifetime,
          visits: EMPTY,
        }),
        MockProvider(AppLockService, {
          appName: 'Trinity Chat',
          locked: locked.asReadonly(),
          status: computed(() =>
            locked() ? ('locked' as const) : ('off' as const),
          ),
          support: signal(NO_USER_PRESENCE).asReadonly(),
          systemAvailable: signal(false).asReadonly(),
          pinState: signal<'ready'>('ready').asReadonly(),
          recoveryOnly: signal(false).asReadonly(),
          systemWaitUntil: signal(null).asReadonly(),
          refreshSupport: () => of(NO_USER_PRESENCE),
        }),
        MockProvider(HostLockIntegrationService, {
          coverPainted: () => of({ kind: 'completed' as const }),
        }),
        MockProvider(AccountRuntimeService, {
          hasActiveAccount: signal(hasActiveAccount).asReadonly(),
        }),
        MockProvider(AppRestartService),
        MockProvider(CallService, {
          activeCall: signal(call),
          attach: () => NEVER,
          elapsed: () => NEVER,
          activeCallParticipants: () => NEVER,
        }),
        MockProvider(WorkspaceNavigationService),
      ],
    });
    return {
      ...rendered,
      state,
      trust,
      recover,
      prompt,
      confirm,
      showToast,
      waiting,
      workspace: TestBed.inject(WorkspaceNavigationService),
      openReport,
      lockState,
      requestHandover,
      lockLifetimeStarted: () => lockLifetimeStarted,
      localeServiceCreated: () => localeServiceCreated,
      router: rendered.fixture.debugElement.injector.get(Router),
      health: rendered.fixture.debugElement.injector.get(
        CapabilityHealthService,
      ),
    };
  }

  it('runs App lock’s away timer from the first render, before anyone signs in', async () => {
    const { lockLifetimeStarted } = await setup({ phase: 'stopped' });
    expect(lockLifetimeStarted()).toBe(1);
  });

  it('creates the locale service at startup so its language effect runs', async () => {
    const { localeServiceCreated } = await setup({ phase: 'stopped' });
    expect(localeServiceCreated()).toBe(1);
  });

  it('mounts App lock’s cover outside the startup screens, closed while unlocked', async () => {
    const { container } = await setup({ phase: 'stopped' });
    const workspace = container.querySelector('div') as HTMLElement;
    const cover = document.querySelector('trn-app-lock-cover');
    expect(cover).toBeTruthy();
    // In its own <body> child, which an open CDK dialog's aria-hidden walk skips. A cover
    // inside a control-flow block would be put back into the root when the block renders.
    expect(cover?.parentElement).toBe(document.body);
    expect(container.contains(cover)).toBe(false);
    expect(screen.getByTestId('app-lock-cover').hasAttribute('open')).toBe(
      false,
    );
    expect(workspace.style.visibility).toBe('');
  });

  it('hides the workspace and opens the cover in the first frame when the app starts locked', async () => {
    const { container } = await setup({ phase: 'stopped' }, [], 'held', true);
    const workspace = container.querySelector('div') as HTMLElement;
    expect(workspace.contains(screen.getByTestId('app-booting'))).toBe(true);
    expect(workspace.style.visibility).toBe('hidden');
    expect(screen.getByTestId('app-lock-cover').hasAttribute('open')).toBe(
      true,
    );
    expect(workspace.contains(screen.getByTestId('app-lock-cover'))).toBe(
      false,
    );
  });

  it('hosts the call inside the app frame, past every startup branch', async () => {
    const { fixture, container } = await setup({ phase: 'stopped' });
    const [callHost] = await fixture.getDeferBlocks();
    await callHost.render(DeferBlockState.Complete);
    expect(
      container.querySelector('trn-call-host')?.closest('.app-frame'),
    ).not.toBeNull();
  });

  it('locks over a running call without touching its iframe, and shows it again on unlock', async () => {
    const locked = signal(false);
    const { fixture, container } = await setup(
      READY,
      [],
      'held',
      locked,
      true,
      {
        id: 1,
        roomId: '!call:hs',
        roomName: 'Design sync',
        accountId: '@me:hs',
        kind: 'rtc',
        widgetUrl: 'trinity://app/element-call/index.html',
        state: 'joined',
        joinedAt: 0,
      },
    );
    const [callHost] = await fixture.getDeferBlocks();
    await callHost.render(DeferBlockState.Complete);
    const frame = container.querySelector('iframe') as HTMLIFrameElement;
    const workspace = container.querySelector('.app-frame') as HTMLElement;
    expect(frame).not.toBeNull();

    locked.set(true);
    fixture.detectChanges();

    expect(container.querySelector('iframe')).toBe(frame);
    expect(workspace.contains(frame)).toBe(true);
    // Hidden, not removed or display:none, so the call's audio keeps playing.
    expect(workspace.style.visibility).toBe('hidden');
    expect(workspace.style.display).toBe('');
    expect(frame.hasAttribute('hidden')).toBe(false);
    expect(frame.style.display).toBe('');
    // The cover is a dialog in <body>, above the frame's stacking context.
    expect(workspace.contains(screen.getByTestId('app-lock-cover'))).toBe(
      false,
    );
    expect(screen.getByTestId('app-lock-cover').hasAttribute('open')).toBe(
      true,
    );

    locked.set(false);
    fixture.detectChanges();
    expect(container.querySelector('iframe')).toBe(frame);
    expect(workspace.style.visibility).toBe('');
    expect(screen.getByTestId('app-lock-cover').hasAttribute('open')).toBe(
      false,
    );
  });

  it('shows the ring prompt in the same deferred block as the call host', async () => {
    const { fixture, container } = await setup(READY);
    const [callHost] = await fixture.getDeferBlocks();
    await callHost.render(DeferBlockState.Complete);
    expect(container.querySelector('trn-call-ring')).not.toBeNull();
  });

  it('puts the call strip under the title bar, above the routed page', async () => {
    const { fixture, container } = await setup(READY);
    const [callHost] = await fixture.getDeferBlocks();
    await callHost.render(DeferBlockState.Complete);
    const host = container.querySelector('trn-call-host') as Element;
    const outlet = container.querySelector('router-outlet') as Element;
    expect(host.previousElementSibling?.tagName).toBe('TRN-TITLE-BAR');
    expect(
      host.compareDocumentPosition(outlet) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps the app-wide status controls below a notched status bar', async () => {
    const { fixture, router, getByTestId } = await setup(READY, [
      { path: 'login', component: RouteProbeComponent },
    ]);

    await router.navigateByUrl('/login');
    await fixture.whenStable();
    fixture.detectChanges();

    // The frame clears the top inset on a page like this one (global.scss), not the page.
    expect(
      getByTestId('system-status-access').closest('.app-frame'),
    ).not.toBeNull();
  });

  it('renders the System status entry from the translation catalog and follows a language change', async () => {
    const { fixture, router, getByTestId } = await setup(READY, [
      { path: 'login', component: RouteProbeComponent },
    ]);
    await router.navigateByUrl('/login');
    await fixture.whenStable();
    fixture.detectChanges();
    const entry = getByTestId('system-status-access');
    expect(entry.textContent?.trim()).toBe('System status');

    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    // The root's other text keeps its English: a missing key throws in tests.
    transloco.setTranslation(
      {
        ...transloco.getTranslation('en'),
        'shell.systemStatus': 'Systemstatus',
      },
      'de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getByTestId('system-status-access')).toBe(entry);
    expect(entry.textContent?.trim()).toBe('Systemstatus');
  });

  it('keeps the healthy fallback on login and removes it across every shell URL', async () => {
    const { fixture, router, getByTestId, queryByTestId } = await setup(READY, [
      { path: 'login', component: RouteProbeComponent },
      { path: 'rooms', component: RouteProbeComponent },
      { path: 'rooms/:roomId', component: RouteProbeComponent },
    ]);

    await router.navigateByUrl('/login');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(getByTestId('system-status-access')).toBeTruthy();

    await router.navigateByUrl('/rooms?view=recent');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryByTestId('system-status-access')).toBeNull();

    await router.navigateByUrl('/rooms/room');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(queryByTestId('system-status-access')).toBeNull();

    await router.navigateByUrl('/login?returnTo=%2Frooms');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(getByTestId('system-status-access')).toBeTruthy();
  });

  it('keeps fast startup calm and reveals routed content only after readiness', async () => {
    const { fixture, state, getByTestId, queryByTestId } = await setup({
      phase: 'starting',
      attempt: 1,
      stage: 'account-restoration',
      settlements: [],
    });
    expect(getByTestId('app-booting').textContent).not.toContain(
      'Restoring your Accounts',
    );

    state.set(READY);
    fixture.detectChanges();
    expect(queryByTestId('app-booting')).toBeNull();
    expect(fixture.nativeElement.querySelector('router-outlet')).toBeTruthy();
  });

  it('names the slow opening step in everyday words', async () => {
    vi.useFakeTimers(TIMERS);
    const { fixture, getByTestId } = await setup({
      phase: 'starting',
      attempt: 1,
      stage: 'workspace-restoration',
      settlements: [],
    });

    await vi.advanceTimersByTimeAsync(5_000);
    fixture.detectChanges();

    expect(getByTestId('app-booting').textContent).toContain(
      'Opening your chats…',
    );
  });

  describe('a verification request to an account that is not on screen', () => {
    async function requested() {
      const result = await setup(READY);
      expect(screen.queryByTestId('verification-waiting')).toBeNull();
      result.waiting.set({ accountId: '@b:hs', otherUserId: null });
      result.fixture.detectChanges();
      expect(screen.getByTestId('verification-waiting').textContent).toContain(
        'Another of your devices is asking to verify with @b:hs.',
      );
      return result;
    }

    it('names the person who asks', async () => {
      const { waiting, fixture } = await requested();
      waiting.set({ accountId: '@b:hs', otherUserId: '@bob:hs' });
      fixture.detectChanges();

      expect(screen.getByTestId('verification-waiting').textContent).toContain(
        '@bob:hs is asking to verify with @b:hs.',
      );
    });

    it('names the account and switches to it', async () => {
      const { workspace, showToast } = await requested();
      vi.mocked(workspace.navigate).mockReturnValue(
        of({ kind: 'ready' } as WorkspaceNavigationOutcome),
      );

      screen.getByRole('button', { name: 'Switch account' }).click();

      expect(workspace.navigate).toHaveBeenCalledWith({
        kind: 'account',
        accountId: '@b:hs',
      });
      expect(showToast).not.toHaveBeenCalled();
    });

    it('says when the switch failed, and keeps the notice', async () => {
      const { workspace, showToast } = await requested();
      vi.mocked(workspace.navigate).mockReturnValue(
        throwError(() => new Error('switch')),
      );

      screen.getByRole('button', { name: 'Switch account' }).click();

      expect(showToast).toHaveBeenCalledWith(
        'Couldn’t switch accounts. Try again.',
        expect.objectContaining({ variant: 'danger' }),
      );
      expect(screen.getByTestId('verification-waiting')).toBeTruthy();
    });

    it('can be dismissed', async () => {
      const { fixture } = await requested();

      screen.getByRole('button', { name: 'Dismiss' }).click();
      fixture.detectChanges();

      expect(screen.queryByTestId('verification-waiting')).toBeNull();
    });
  });

  describe('a stalled startup', () => {
    const starting = (
      stage: ApplicationStartupStage,
      attempt = 1,
    ): ApplicationRuntimeState => ({
      phase: 'starting',
      attempt,
      stage,
      settlements: [],
    });

    it('offers a way out after 15 s without progress, without moving focus', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, queryByTestId } = await setup(
        starting('workspace-restoration'),
      );

      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS - 1);
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      fixture.detectChanges();
      expect(
        screen.getByTestId('app-booting').querySelector('[aria-live]')
          ?.textContent,
      ).toContain('Still starting…');
      const actions = within(screen.getByTestId('app-startup-stalled'));
      expect(
        actions.getByRole('button', { name: 'Retry startup' }),
      ).toBeInTheDocument();
      expect(
        actions.getByRole('button', { name: 'System status' }),
      ).toBeInTheDocument();
      // No account is restored yet, so there is none to remove.
      expect(
        actions.queryByRole('button', { name: 'Remove account' }),
      ).toBeNull();
      expect(document.activeElement).toBe(document.body);
    });

    it('restarts the 15 s wait whenever a stage advances', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, state, queryByTestId } = await setup(
        starting('account-restoration'),
      );

      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS - 1_000);
      state.set(starting('session-capabilities'));
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS - 1_000);
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).toBeNull();

      await vi.advanceTimersByTimeAsync(1_000);
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).not.toBeNull();

      // A retried attempt is progress too.
      state.set(starting('session-capabilities', 2));
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).toBeNull();
    });

    it('goes away when startup finishes or the watchdog blocks it', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, state, queryByTestId } = await setup(
        starting('readiness'),
      );
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS);
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).not.toBeNull();

      state.set(READY);
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).toBeNull();

      state.set(starting('readiness', 2));
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS);
      fixture.detectChanges();
      state.set(
        blocked(
          {
            stage: 'readiness',
            recovery: 'retry-startup',
            diagnostic: { code: 'application-startup-watchdog-expired' },
          },
          2,
        ),
      );
      fixture.detectChanges();
      expect(queryByTestId('app-startup-stalled')).toBeNull();
      expect(queryByTestId('app-startup-blocked')).not.toBeNull();
    });

    it('retries through the startup recovery and keeps focus in the startup status', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, recover } = await setup(starting('readiness'));
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS);
      fixture.detectChanges();

      const retry = screen.getByRole('button', { name: 'Retry startup' });
      retry.focus();
      retry.click();

      expect(recover).toHaveBeenCalledExactlyOnceWith('retry-startup');
      // The button goes with the stall notice; focus stays in the startup screen.
      expect(document.activeElement).toBe(
        screen.getByTestId('app-startup-status'),
      );
    });

    it('removes a restored account behind its confirm, then says so instead of the blocked page', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, state, recover, confirm } = await setup(
        starting('readiness'),
        [],
        'held',
        false,
        true,
      );
      recover.mockReturnValue(NEVER);
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS);
      fixture.detectChanges();

      screen.getByRole('button', { name: 'Remove account' }).click();
      await vi.advanceTimersByTimeAsync(0);

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ header: 'Remove account and sign in again' }),
      );
      expect(recover).toHaveBeenCalledExactlyOnceWith('reauthenticate');

      // The runtime ended the stalled attempt and is removing the account.
      state.set(
        blocked({
          stage: 'readiness',
          recovery: 'retry-startup',
          secondaryRecovery: 'reauthenticate',
          diagnostic: { code: 'application-startup-stalled' },
        }),
      );
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);

      expect(screen.queryByTestId('app-startup-blocked')).toBeNull();
      expect(screen.getByTestId('app-startup-status').textContent).toContain(
        'Removing account…',
      );
      expect(document.activeElement).toBe(
        screen.getByTestId('app-startup-status'),
      );
    });

    it('withdraws the removal confirm once the stall notice goes away', async () => {
      vi.useFakeTimers(TIMERS);
      const { fixture, state, confirm } = await setup(
        starting('readiness'),
        [],
        'held',
        false,
        true,
      );
      confirm.mockReturnValue(NEVER);
      await vi.advanceTimersByTimeAsync(STARTUP_STALL_NOTICE_MS);
      fixture.detectChanges();
      screen.getByRole('button', { name: 'Remove account' }).click();
      await vi.advanceTimersByTimeAsync(0);
      const { closeWhen } = confirm.mock.calls[0][0] as {
        closeWhen?: Observable<unknown>;
      };
      const withdrawn = vi.fn();
      closeWhen?.subscribe(withdrawn);

      state.set(READY);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);

      expect(withdrawn).toHaveBeenCalledOnce();
    });
  });

  it('asks to unlock the keychain when it blocks startup', async () => {
    const { getByTestId } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-secure-storage-unavailable' },
      }),
    );

    expect(getByTestId('app-startup-blocked').textContent).toContain(
      'Your system keychain is locked or unavailable. Unlock it and try again.',
    );
    expect(getByTestId('app-startup-recovery').textContent).toContain(
      'Retry startup',
    );
  });

  // The desktop shell keeps its first keyring answer until it quits, and closing its window
  // only hides it, so a retry there could never succeed.
  it('restarts the desktop app when the keychain blocks startup', async () => {
    const relaunch = vi.fn();
    vi.stubGlobal(
      'trinityDesktop',
      desktopBridgeFixture({ capabilities: { titleBar: { relaunch } } }),
    );
    const { getByTestId, recover } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-secure-storage-unavailable' },
      }),
    );

    expect(getByTestId('app-startup-blocked').textContent).toContain(
      'Your system keychain is locked or unavailable. Unlock it, then restart Trinity Chat.',
    );
    const restart = getByTestId('app-startup-recovery');
    expect(restart.textContent).toContain('Restart Trinity Chat');
    restart.click();

    expect(relaunch).toHaveBeenCalledOnce();
    expect(recover).not.toHaveBeenCalled();
  });

  it('offers account removal behind a confirm when the keychain blocks startup', async () => {
    const { fixture, getByTestId, recover, confirm } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-secure-storage-unavailable' },
      }),
    );
    const remove = getByTestId('app-startup-secondary-recovery');
    expect(remove.textContent).toContain('Remove account');
    expect(getByTestId('app-startup-blocked').textContent).toContain(
      'Account @alice:example.org',
    );

    confirm.mockReturnValueOnce(of(false));
    remove.click();
    fixture.detectChanges();
    expect(recover).not.toHaveBeenCalled();

    remove.click();
    fixture.detectChanges();
    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        header: 'Remove account and sign in again',
        message: expect.stringContaining('local encryption keys'),
      }),
    );
    expect(recover).toHaveBeenCalledExactlyOnceWith('reauthenticate');
  });

  it('offers a retry first and erasing second when saved data cannot be read', async () => {
    const { fixture, getByTestId, recover, prompt } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reset-installation',
        diagnostic: { code: 'account-local-state-unavailable' },
      }),
    );
    expect(getByTestId('app-startup-blocked').textContent).toContain(
      'Trinity Chat could not read its saved data on this device. Try again before removing anything.',
    );
    expect(getByTestId('app-startup-recovery').textContent).toContain(
      'Retry startup',
    );
    expect(getByTestId('app-startup-blocked').textContent).not.toContain(
      '@alice:example.org',
    );
    const erase = getByTestId('app-startup-secondary-recovery');
    expect(erase.textContent).toContain('Reset this installation');

    prompt.mockReturnValueOnce(of('RESET TRINITY CHAT'));
    erase.click();
    fixture.detectChanges();
    expect(recover).toHaveBeenCalledExactlyOnceWith('reset-installation');
  });

  it('focuses blocked startup on user-function copy and confirms Account removal', async () => {
    const { fixture, getByTestId, recover, confirm } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'reauthenticate',
        diagnostic: { code: 'active-account-unavailable' },
      }),
    );
    expect(getByTestId('app-startup-blocked').textContent).toContain(
      'required account session',
    );
    getByTestId('app-startup-recovery').click();
    fixture.detectChanges();
    expect(recover).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        header: 'Remove account and sign in again',
        confirmText: 'Remove account',
        variant: 'danger',
      }),
    );
  });

  it('preserves exact RESET TRINITY CHAT and DEFAULTS confirmations', async () => {
    const installation = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reset-installation',
        diagnostic: { code: 'account-local-state-unavailable' },
      }),
    );
    installation.prompt.mockReturnValueOnce(of('RESET TRINITY CHAT'));
    installation.getByTestId('app-startup-secondary-recovery').click();
    installation.fixture.detectChanges();
    expect(installation.recover).toHaveBeenCalledOnce();
    expect(installation.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ placeholder: 'RESET TRINITY CHAT' }),
    );

    installation.state.set(
      blocked(
        {
          stage: 'preference-hydration',
          recovery: 'reset-preferences',
          diagnostic: { code: 'preference-safe-baseline-unavailable' },
        },
        2,
      ),
    );
    installation.fixture.detectChanges();
    installation.prompt.mockReturnValueOnce(of('DEFAULTS'));
    installation.getByTestId('app-startup-recovery').click();
    installation.fixture.detectChanges();
    expect(installation.recover).toHaveBeenCalledTimes(2);
    expect(installation.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ placeholder: 'DEFAULTS' }),
    );
  });

  it('presents System status as a surface that Escape closes', async () => {
    const { fixture, getByTestId } = await setup(READY);
    await openSystemStatusFrom(getByTestId('system-status-access'), fixture);
    expect(screen.getByRole('dialog', { name: 'System status' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBe(
      document.activeElement,
    );

    document.body.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        keyCode: 27,
        bubbles: true,
      }),
    );
    settle(fixture);

    expect(screen.queryByRole('dialog', { name: 'System status' })).toBeNull();
    expect(
      fixture.debugElement.injector.get(SystemStatusVisibilityService).open(),
    ).toBe(false);
  });

  it('closes the System status surface when its state closes', async () => {
    const { fixture, getByTestId } = await setup(READY);
    await openSystemStatusFrom(getByTestId('system-status-access'), fixture);

    fixture.debugElement.injector.get(SystemStatusVisibilityService).close();
    settle(fixture);

    expect(screen.queryByRole('dialog', { name: 'System status' })).toBeNull();
  });

  it('does not open System status when it closes while its chunk loads', async () => {
    const { fixture, getByTestId } = await setup(READY);
    const visibility = fixture.debugElement.injector.get(
      SystemStatusVisibilityService,
    );
    getByTestId('system-status-access').click();
    settle(fixture);
    visibility.close();
    await import('./system-status/system-status.component');
    await new Promise((resolve) => setTimeout(resolve));
    settle(fixture);

    expect(screen.queryByRole('dialog', { name: 'System status' })).toBeNull();
    expect(visibility.open()).toBe(false);
  });

  it('reports a System status chunk that fails to load and clears its state', async () => {
    vi.doMock('./system-status/system-status.component', () => {
      throw new Error('chunk unavailable');
    });
    try {
      // Vitest applies a pending mock on the next import to resolve; make that this one, not
      // whichever of the root's on-demand chunks happens to be fetched first.
      await expect(
        import('./system-status/system-status.component'),
      ).rejects.toThrow();
      const { fixture, getByTestId, showToast } = await setup(READY);
      getByTestId('system-status-access').click();
      settle(fixture);

      await vi.waitFor(() =>
        expect(showToast).toHaveBeenCalledWith(
          'Could not open System status. Please try again.',
          expect.objectContaining({ variant: 'danger' }),
        ),
      );
      settle(fixture);
      expect(
        screen.queryByRole('dialog', { name: 'System status' }),
      ).toBeNull();
      expect(
        fixture.debugElement.injector.get(SystemStatusVisibilityService).open(),
      ).toBe(false);
    } finally {
      vi.doUnmock('./system-status/system-status.component');
      // The same for the unmock, so the next test's first open gets the real component.
      await import('./system-status/system-status.component');
    }
  });

  it('retries a failed System status chunk on the next open', async () => {
    vi.doMock('./system-status/system-status.component', () => {
      throw new Error('chunk unavailable');
    });
    // As above: settle the mock, and later the unmock, on this import.
    await expect(
      import('./system-status/system-status.component'),
    ).rejects.toThrow();
    const { fixture, getByTestId, showToast } = await setup(READY);
    try {
      getByTestId('system-status-access').click();
      settle(fixture);
      await vi.waitFor(() => expect(showToast).toHaveBeenCalled());
    } finally {
      vi.doUnmock('./system-status/system-status.component');
      await import('./system-status/system-status.component');
    }

    await openSystemStatusFrom(getByTestId('system-status-access'), fixture);

    expect(screen.getByRole('dialog', { name: 'System status' })).toBeTruthy();
  });

  it('stacks System status over an open dialog and closes it first', async () => {
    const { fixture, getByTestId } = await setup(READY);
    const surfaces = TestBed.inject(TrnSurfaceService);
    surfaces.open(ProbeDialogComponent, { ariaLabel: 'Probe' });
    settle(fixture);
    await openSystemStatusFrom(getByTestId('system-status-access'), fixture);
    expect(screen.getByRole('dialog', { name: 'System status' })).toBeTruthy();

    expect(surfaces.closeTopmost()).toBe(true);
    settle(fixture);

    expect(screen.queryByRole('dialog', { name: 'System status' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Probe' })).toBeTruthy();
    expect(
      fixture.debugElement.injector.get(SystemStatusVisibilityService).open(),
    ).toBe(false);
    surfaces.closeAll();
  });

  it('keeps routed content while grouping scoped problems in System status', async () => {
    const { fixture, health, getByTestId } = await setup(READY);
    const context = Symbol('private-account-id');
    health.presentForAccount(context, '@private:example.org');
    health.report(
      healthFact({
        capability: 'accounts',
        operation: 'restore',
        context,
        code: 'account-restore-transient-network',
      }),
      () => of({ kind: 'success' as const }),
    );
    fixture.detectChanges();

    expect(
      getByTestId('app-capability-summary').closest('trn-banner'),
    ).toBeTruthy();
    expect(getByTestId('app-capability-summary').textContent).toContain(
      'A background Account needs attention.',
    );
    await openSystemStatus(fixture);
    const status = screen.getByTestId('system-status');
    expect(status.textContent).toContain('Accounts');
    expect(status.textContent).toContain('Alice');
    expect(status.textContent).not.toContain('@private:example.org');
    expect(status.textContent).toContain('1 actionable scope');
  });

  it('shows the summary bar on a non-shell route for a limited problem', async () => {
    const { fixture, router, health, getByTestId, getByRole } = await setup(
      READY,
      [{ path: 'login', component: RouteProbeComponent }],
    );
    await router.navigateByUrl('/login');
    reportLimited(health);
    settle(fixture);

    expect(getByTestId('app-capability-summary')).toBeTruthy();
    expect(getByRole('button', { name: 'System status' })).toBeTruthy();
    expect(getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });

  it('shows no summary bar on the shell route, even for a blocking problem', async () => {
    const { fixture, router, health, queryByTestId } = await setup(READY, [
      { path: 'rooms', component: RouteProbeComponent },
    ]);
    await router.navigateByUrl('/rooms');
    health.report(
      healthFact({
        capability: 'host',
        operation: 'contract',
        context: Symbol('host'),
        condition: 'blocked',
        code: 'host-contract-unavailable',
      }),
      () => of({ kind: 'success' as const }),
    );
    settle(fixture);

    expect(queryByTestId('app-capability-summary')).toBeNull();
    expect(queryByTestId('system-status-access')).toBeNull();
  });

  it('keeps the summary bar when the encryption prompt is also pending', async () => {
    const { fixture, health, trust, getByTestId } = await setup(READY);
    reportLimited(health);
    trust.set('needs-setup');
    fixture.detectChanges();
    expect(getByTestId('app-capability-summary')).toBeTruthy();
  });

  it('opens Overview and navigates to safe Support details without leaving startup', async () => {
    const { fixture, getByRole } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'reauthenticate',
        diagnostic: { code: 'active-account-unavailable' },
      }),
    );
    // The startup entry point is available independently of a ready Workspace.
    await openSystemStatusFrom(
      getByRole('button', { name: 'System status' }),
      fixture,
    );
    const navigation = screen.getByRole('navigation', {
      name: 'System status sections',
    });
    expect(navigation).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(screen.getByTestId('system-status').textContent).toContain(
      'Trinity Chat could not finish starting',
    );

    screen.getByRole('button', { name: 'Support details' }).click();
    settle(fixture);
    expect(
      screen.getByRole('heading', { name: 'Support details' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Copy support details' }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
    expect(screen.getByTestId('app-startup-blocked')).toBeTruthy();
  });

  it('opens Report a bug over Support details, even while startup is blocked', async () => {
    const { fixture, getByRole, openReport } = await setup(
      blocked({
        stage: 'account-restoration',
        recovery: 'reauthenticate',
        diagnostic: { code: 'active-account-unavailable' },
      }),
    );

    await openSystemStatusFrom(
      getByRole('button', { name: 'System status' }),
      fixture,
    );
    screen.getByRole('button', { name: 'Support details' }).click();
    settle(fixture);
    screen.getByTestId('system-status-report-bug').click();
    settle(fixture);

    expect(openReport).toHaveBeenCalledOnce();
  });

  it('keeps the selected capability through refresh and returns to Overview when it resolves', async () => {
    const { fixture, health, getByRole } = await setup(READY);
    const fact = healthFact({
      capability: 'accounts',
      operation: 'restore',
      context: Symbol('account'),
      code: 'account-restore-transient-network',
    });
    health.report(fact, () => of({ kind: 'success' as const }));
    fixture.detectChanges();
    await openSystemStatusFrom(
      getByRole('button', { name: 'System status' }),
      fixture,
    );
    screen.getByRole('button', { name: 'Accounts' }).click();
    settle(fixture);
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeTruthy();

    health.report(fact, () => of({ kind: 'success' as const }));
    settle(fixture);
    expect(screen.getByRole('button', { name: 'Accounts' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    health.reset();
    settle(fixture);
    expect(screen.queryByRole('button', { name: 'Accounts' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(screen.getByTestId('system-status-all-working')).toBeTruthy();
  });

  it('returns mobile Back to sections before dismissing System status', async () => {
    const width = Object.getOwnPropertyDescriptor(window, 'innerWidth')!;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    });
    try {
      const { fixture, getByTestId } = await setup(READY);
      await openSystemStatusFrom(getByTestId('system-status-access'), fixture);
      screen.getByRole('button', { name: 'Back to sections' }).click();
      settle(fixture);
      expect(screen.getByTestId('system-status-detail')).toHaveClass(
        'settings-pane--hidden',
      );
      expect(screen.getByTestId('system-status-directory')).not.toHaveClass(
        'settings-pane--hidden',
      );
      screen.getByRole('button', { name: 'Support details' }).click();
      settle(fixture);
      expect(
        screen.getByRole('heading', { name: 'Support details' }),
      ).toBeTruthy();

      const back = TestBed.inject(WorkspaceBackService);
      await firstValueFrom(back.back());
      settle(fixture);
      expect(screen.getByTestId('system-status-directory')).not.toHaveClass(
        'settings-pane--hidden',
      );
      // With the list showing nothing is registered; the host's Back closes the surface.
      await expect(firstValueFrom(back.back())).resolves.toEqual({
        kind: 'unhandled',
      });
      expect(TestBed.inject(TrnSurfaceService).closeTopmost()).toBe(true);
      settle(fixture);
      expect(screen.queryByTestId('system-status')).toBeNull();
      await openSystemStatusFrom(getByTestId('system-status-access'), fixture);
      expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    } finally {
      Object.defineProperty(window, 'innerWidth', width);
    }
  });

  it('keeps an all-working System status entry point available', async () => {
    const { fixture, getByTestId } = await setup(READY);
    await openSystemStatusFrom(getByTestId('system-status-access'), fixture);
    expect(
      screen.getByTestId('system-status-all-working').textContent,
    ).toContain('All systems are working');
  });

  it('uses the safe generic catalogue entry for an unknown fault', async () => {
    const { fixture, health } = await setup(READY);
    health.report(
      healthFact({
        capability: 'future',
        operation: 'unrecognized',
        context: Symbol(),
        ownership: 'released',
        code: 'safe-unknown-code',
      }),
      () => of({ kind: 'unavailable' as const }),
    );
    fixture.detectChanges();
    await openSystemStatus(fixture);
    expect(screen.getByTestId('system-status').textContent).toContain(
      'A feature needs attention',
    );
    expect(
      document.querySelector('.system-status__entry')?.textContent,
    ).not.toContain('safe-unknown-code');
  });

  it('never renders the routes while another tab runs Trinity', async () => {
    vi.useFakeTimers(TIMERS);
    const { fixture, queryByTestId } = await setup({
      phase: 'waiting-for-session',
      attempt: 1,
      settlements: [],
    });

    await vi.advanceTimersByTimeAsync(1_000);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('router-outlet')).toBeNull();
    expect(queryByTestId('app-startup-blocked')).toBeNull();
  });

  it('keeps the startup spinner for 500 ms, then shows the waiting notice instead of the workspace', async () => {
    vi.useFakeTimers(TIMERS);
    const { fixture, requestHandover, queryByTestId } = await setup(
      { phase: 'waiting-for-session', attempt: 1, settlements: [] },
      [],
      'waiting',
    );

    // A reloaded tab is usually granted its old page's lock by then: no false notice.
    await vi.advanceTimersByTimeAsync(400);
    fixture.detectChanges();
    expect(queryByTestId('app-booting')).not.toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();

    await vi.advanceTimersByTimeAsync(200);
    fixture.detectChanges();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Trinity Chat is open in another tab',
      }),
    ).toBeInTheDocument();
    expect(queryByTestId('app-booting')).toBeNull();
    expect(queryByTestId('app-startup-blocked')).toBeNull();

    screen.getByRole('button', { name: 'Use here' }).click();

    expect(requestHandover).toHaveBeenCalledOnce();
  });

  it('follows the lock from "Use here" to "Try again"', async () => {
    vi.useFakeTimers(TIMERS);
    const { fixture, lockState } = await setup(
      { phase: 'waiting-for-session', attempt: 1, settlements: [] },
      [],
      'waiting',
    );
    await vi.advanceTimersByTimeAsync(600);

    lockState.set('taking-over');
    fixture.detectChanges();
    expect(screen.getByTestId('session-lock-status')).toHaveTextContent(
      'Moving Trinity Chat to this tab…',
    );

    lockState.set('handover-timed-out');
    fixture.detectChanges();
    expect(screen.getByTestId('session-lock-status')).toHaveTextContent(
      'The other tab didn’t respond. It may be asleep or busy.',
    );
    expect(
      screen.getByRole('button', { name: 'Try again' }),
    ).toBeInTheDocument();
  });

  it('shows the secure-connection notice, not the startup recovery page, when the lock is unavailable', async () => {
    const { queryByTestId } = await setup(
      blocked({
        stage: 'session-lock',
        recovery: 'retry-startup',
        diagnostic: { code: 'session-lock-unavailable' },
      }),
      [],
      'unavailable',
    );

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Trinity Chat needs a secure connection',
      }),
    ).toBeInTheDocument();
    expect(queryByTestId('app-startup-blocked')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'System status' }),
    ).toBeInTheDocument();
  });
});
