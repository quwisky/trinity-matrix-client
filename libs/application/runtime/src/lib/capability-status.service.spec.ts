import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import {
  TrustService,
  TrustSlotForecastService,
  type SlotForecast,
  type TrustStatus,
} from '@trinity/data-access/trust';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { BUILD_INFO } from '@trinity/platform-native';
import type { CapabilityRecovery } from '@trinity/runtime/projection';
import { firstValueFrom, of, toArray } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplicationRuntimeService } from './application-runtime.service';
import type { ApplicationRuntimeState } from './application-runtime.models';
import {
  CAPABILITY_STATUS_CATALOG,
  capabilityStatusCopy,
} from './capability-status.catalog';
import { CapabilityHealthService } from './capability-health.service';
import { CapabilityStatusService } from './capability-status.service';
import { PointerPressService } from './pointer-press.service';
import { healthFact } from './testing/capability-health.fixture';
import { TranslocoService } from '@jsverse/transloco';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

describe('CapabilityStatusService', () => {
  let health: CapabilityHealthService;
  let status: CapabilityStatusService;
  let runtimeState: WritableSignal<ApplicationRuntimeState>;
  let trust: WritableSignal<TrustStatus>;
  let setupElsewhere: WritableSignal<boolean>;
  let pressed: WritableSignal<boolean>;
  let forecast: WritableSignal<SlotForecast | null>;
  let keyBackupActive: WritableSignal<boolean | null>;
  let storeEncrypted: WritableSignal<boolean | null>;
  let activeUserId: WritableSignal<string | null>;
  let accountIds: WritableSignal<readonly string[]>;
  let slidingSyncLost: WritableSignal<readonly string[]>;
  let restarting: WritableSignal<ReadonlySet<string>>;

  beforeEach(() => {
    runtimeState = signal({ phase: 'ready', attempt: 7, settlements: [] });
    trust = signal<TrustStatus>('ready');
    setupElsewhere = signal(false);
    pressed = signal(false);
    forecast = signal<SlotForecast | null>(null);
    keyBackupActive = signal<boolean | null>(true);
    storeEncrypted = signal<boolean | null>(true);
    activeUserId = signal<string | null>('@a:hs');
    accountIds = signal<readonly string[]>(['@a:hs']);
    slidingSyncLost = signal<readonly string[]>([]);
    restarting = signal<ReadonlySet<string>>(new Set());
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        CapabilityHealthService,
        CapabilityStatusService,
        {
          provide: TrustService,
          useValue: {
            status: trust,
            recoverySetupElsewhere: setupElsewhere,
            keyBackupActive,
          },
        },
        {
          provide: MatrixClientService,
          useValue: {
            activeUserId,
            accountIds,
            slidingSyncLost,
            suspended: signal<readonly string[]>([]),
            restarting,
            cryptoStoreEncrypted: storeEncrypted,
          },
        },
        { provide: PointerPressService, useValue: { pressed } },
        { provide: TrustSlotForecastService, useValue: { forecast } },
        {
          provide: ApplicationRuntimeService,
          useValue: {
            state: runtimeState,
          },
        },
        {
          provide: BUILD_INFO,
          useValue: { version: '1.2.3', commit: 'private', builtAt: 'private' },
        },
        {
          provide: AccountIdentitiesService,
          useValue: {
            identityOf: (id: string) => ({
              userId: id,
              displayName: id === '@a:hs' ? 'Alice' : 'Bob',
              avatarMxc: id === '@a:hs' ? 'mxc://hs/alice' : null,
            }),
          },
        },
      ],
    });
    health = TestBed.inject(CapabilityHealthService);
    status = TestBed.inject(CapabilityStatusService);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('catalogues every current operation and retains a safe generic entry', () => {
    expect(Object.keys(CAPABILITY_STATUS_CATALOG).sort()).toEqual(
      [
        'accounts:restore',
        'badge:support',
        'host:contract',
        'identity:presence',
        'notifications:presentation',
        'notifications:room-rules',
        'preferences:apply-appearance',
        'preferences:hydrate-account-scope',
        'preferences:hydrate-appearance',
        'preferences:hydrate-composer',
        'preferences:hydrate-date-time',
        'preferences:hydrate-feature-flags',
        'preferences:hydrate-gestures',
        'preferences:hydrate-gifs',
        'preferences:hydrate-language',
        'preferences:hydrate-privacy',
        'preferences:hydrate-mention-inbox',
        'preferences:hydrate-rail-unread',
        'preferences:hydrate-shell-layout',
        'preferences:hydrate-shortcuts',
        'preferences:hydrate-system-lines',
        'push:registration',
        'room-administration:bans',
        'room-administration:members',
        'room-administration:permissions',
        'room-library:hydrate-order',
        'storage:persistence',
        'storage:space',
        'trust:projection',
        'updates:check',
      ].sort(),
    );
    const transloco = TestBed.inject(TranslocoService);
    // A key the English file lacks throws here.
    for (const { capability, ...keys } of Object.values(
      CAPABILITY_STATUS_CATALOG,
    )) {
      transloco.translate([
        `status.capability.${capability}`,
        ...Object.values(keys),
      ]);
    }
    const unknown = capabilityStatusCopy({
      capability: 'new',
      operation: 'future',
      condition: 'degraded',
      code: 'future-private-detail',
    });
    expect({
      heading: transloco.translate(unknown.heading),
      recovery: transloco.translate(unknown.recovery),
      safeDiagnosticReason: unknown.safeDiagnosticReason,
    }).toEqual({
      heading: 'A feature needs attention',
      recovery: 'Try again',
      safeDiagnosticReason: 'unrecognized-capability-status',
    });
    expect(
      capabilityStatusCopy({
        capability: 'accounts',
        operation: 'restore',
        condition: 'degraded',
        code: 'account-private-detail',
      }),
    ).toEqual(unknown);
  });

  it('recognises a restore stopped by an unavailable keychain', () => {
    expect(
      capabilityStatusCopy({
        capability: 'accounts',
        operation: 'restore',
        condition: 'degraded',
        code: 'account-restore-secure-storage-unavailable',
      }).safeDiagnosticReason,
    ).toBe('account-restore-secure-storage-unavailable');
  });

  it('recognises a restore that lost its crypto store key', () => {
    expect(
      capabilityStatusCopy({
        capability: 'accounts',
        operation: 'restore',
        condition: 'degraded',
        code: 'account-restore-crypto-store-key-lost',
      }).safeDiagnosticReason,
    ).toBe('account-restore-crypto-store-key-lost');
  });

  it('lists independent startup blockers in dependency order', () => {
    runtimeState.set({
      phase: 'blocked',
      attempt: 8,
      failure: {
        stage: 'session-capabilities',
        recovery: 'retry-startup',
        diagnostic: { code: 'room-library-projection-preparation-failed' },
      },
      settlements: [
        {
          producer: 'browser-storage-persistence',
          stage: 'session-capabilities',
          status: 'blocked',
        },
        {
          producer: 'host-contract',
          stage: 'host-negotiation',
          status: 'blocked',
        },
        {
          producer: 'room-library',
          stage: 'session-capabilities',
          status: 'blocked',
        },
      ],
    });
    expect(status.startupBlockers().map(({ producer }) => producer)).toEqual([
      'host-contract',
      'room-library',
      'browser-storage-persistence',
    ]);
    expect(status.startupRecovery()).toBe('Retry startup');
    expect(status.actionableCount()).toBe(3);
  });

  it('offers account removal beside retry when the keychain blocks startup', () => {
    runtimeState.set({
      phase: 'blocked',
      attempt: 1,
      failure: {
        stage: 'account-restoration',
        recovery: 'retry-startup',
        secondaryRecovery: 'reauthenticate',
        diagnostic: { code: 'account-secure-storage-unavailable' },
      },
      settlements: [],
    });

    expect(status.startupRecovery()).toBe('Retry startup');
    expect(status.startupSecondaryRecovery()).toBe('Remove account');
  });

  it('counts distinct actionable scopes and groups view-only Account identities', () => {
    const firstContext = report('@a:hs', 'accounts', 'restore');
    report('@b:hs', 'accounts', 'restore');
    report('@a:hs', 'room-library', 'hydrate-order');
    health.report(
      healthFact({
        capability: 'accounts',
        operation: 'restore',
        context: firstContext,
        generation: 2,
        code: 'account-restore-transient-network',
      }),
      () => of({ kind: 'success' as const }),
    );
    expect(status.actionableCount()).toBe(3);
    expect(
      status
        .groups()
        .find(({ capability }) => capability === 'Accounts')
        ?.entries.map(({ account }) => account?.name),
    ).toEqual(['Alice', 'Bob']);

    const expected = Symbol();
    health.report(
      {
        capability: 'push',
        operation: 'registration',
        context: expected,
        generation: 1,
        demanded: false,
        preparation: 'acknowledged',
        ownership: 'released',
        condition: 'not-applicable',
        code: 'push-registration-not-configured',
      },
      () => of({ kind: 'unavailable' as const }),
    );
    expect(status.actionableCount()).toBe(3);
  });

  it('suppresses one occurrence but resurfaces recurrence and failed recovery', async () => {
    const context = report('@a:hs', 'accounts', 'restore', () =>
      of({ kind: 'failure' as const }),
    );
    const entry = status.visibleEntries()[0]!;
    status.dismiss(entry);
    expect(status.visibleEntries()).toHaveLength(0);

    await firstValueFrom(health.recover(entry.problem).pipe(toArray()));
    expect(status.visibleEntries()).toHaveLength(1);
    status.dismiss(status.visibleEntries()[0]!);
    health.report(
      {
        ...entry.problem,
        context,
        generation: 2,
        condition: 'available',
        code: 'account-restore-ready',
      },
      () => of({ kind: 'success' as const }),
    );
    health.report(
      {
        ...entry.problem,
        context,
        generation: 3,
        condition: 'degraded',
        code: 'account-restore-crypto-failure',
      },
      () => of({ kind: 'success' as const }),
    );
    expect(status.visibleEntries()).toHaveLength(1);
  });

  it('resurfaces a materially different failure at the same severity', () => {
    const context = report('@a:hs', 'accounts', 'restore');
    const entry = status.visibleEntries()[0]!;
    status.dismiss(entry);
    health.report(
      {
        ...entry.problem,
        context,
        generation: 2,
        code: 'account-restore-crypto-failure',
      },
      () => of({ kind: 'success' as const }),
    );
    expect(status.visibleEntries()).toHaveLength(1);
    expect(status.visibleEntries()[0]?.problem.occurrence).toBe(2);
  });

  it('exports only the explicit safe support-detail fields', () => {
    report('@a:hs', 'accounts', 'restore');
    const details = status.supportDetails();
    expect(details).toContain('"attempt": 7');
    expect(details).toContain('"version": "1.2.3"');
    expect(details).not.toContain('@a:hs');
    expect(details).not.toContain('Alice');
    expect(details).not.toContain('mxc://');
    expect(details).not.toContain('private');
  });

  it('labels the support details of a tab waiting for another tab as startup', () => {
    runtimeState.set({
      phase: 'waiting-for-session',
      attempt: 3,
      settlements: [],
    });
    report('@a:hs', 'accounts', 'restore');

    const details = status.supportDetails();

    expect(details).toContain('"stage": "startup"');
    expect(details).toContain('"attempt": 3');
  });

  it('announces genuine recovery but not duplicates or expected-state retirement', () => {
    const context = report('@a:hs', 'accounts', 'restore');
    const problem = status.entries()[0]!.problem;
    health.report(problem, () => of({ kind: 'success' as const }));
    expect(status.recoveryAnnouncement()).toBe('');

    health.report(
      {
        ...problem,
        context,
        generation: 2,
        demanded: false,
        condition: 'disabled',
        code: 'not-configured',
      },
      () => of({ kind: 'unavailable' as const }),
    );
    expect(status.recoveryAnnouncement()).toBe('');

    health.report(
      {
        ...problem,
        context,
        generation: 3,
        condition: 'degraded',
        code: 'account-restore-crypto-failure',
      },
      () => of({ kind: 'success' as const }),
    );
    health.report(
      {
        ...problem,
        context,
        generation: 4,
        condition: 'available',
        code: 'account-restore-ready',
      },
      () => of({ kind: 'success' as const }),
    );
    expect(status.recoveryAnnouncement()).toBe('Accounts recovered.');
  });

  describe('attention notices', () => {
    const kinds = () => status.attention().map((item) => item.kind);
    const encryption = () =>
      status.attention().find((item) => item.kind === 'encryption') ?? null;

    it('hides a dismissed prompt only while this account needs that kind of prompt', () => {
      trust.set('needs-setup');
      expect(kinds()).toEqual(['encryption']);
      status.dismissEncryption('needs-setup');
      expect(kinds()).toEqual([]);

      // Set up elsewhere in the meantime: a different state, so the prompt returns.
      trust.set('needs-verification');
      expect(kinds()).toEqual(['encryption']);

      activeUserId.set('@b:hs');
      trust.set('needs-setup');
      expect(kinds()).toEqual(['encryption']);
    });

    it('forgets a dismissal once the account is ready, so a later reset prompts again', () => {
      trust.set('needs-setup');
      status.dismissEncryption('needs-setup');
      expect(kinds()).toEqual([]);

      trust.set('ready');
      TestBed.tick();
      trust.set('needs-setup');
      expect(kinds()).toEqual(['encryption']);
    });

    describe('a notice that moves the page', () => {
      const compact = signal(true);
      let want: WritableSignal<boolean>;
      let urgent: WritableSignal<boolean>;
      let shown: () => boolean;

      beforeEach(() => {
        compact.set(true);
        want = signal(false);
        urgent = signal(false);
        shown = status.settleBanner(want, urgent);
        // Read as a rendered notice would be: a hold compares with the last value shown.
        expect(shown()).toBe(false);
      });

      function arriveInShell(): void {
        status.shellDisplayed(compact);
        TestBed.tick();
        want.set(true);
        TestBed.tick();
      }

      it('holds a change while a pointer is pressed and applies it on release', () => {
        pressed.set(true);
        want.set(true);
        TestBed.tick();
        expect(shown()).toBe(false);

        pressed.set(false);
        TestBed.tick();
        expect(shown()).toBe(true);
      });

      it('waits for the next page or room switch on a compact layout', () => {
        arriveInShell();
        expect(shown()).toBe(false);

        status.releaseLateBanners();
        TestBed.tick();
        expect(shown()).toBe(true);
      });

      it('appears at once on a layout that is not compact', () => {
        compact.set(false);
        arriveInShell();
        expect(shown()).toBe(true);
      });

      it('shows an urgent notice at once', () => {
        urgent.set(true);
        arriveInShell();
        expect(shown()).toBe(true);
      });

      it('keeps a release that happens during a press for when the press ends', () => {
        status.shellDisplayed(compact);
        pressed.set(true);
        want.set(true);
        status.releaseLateBanners();
        TestBed.tick();
        expect(shown()).toBe(false);

        pressed.set(false);
        TestBed.tick();
        expect(shown()).toBe(true);
      });

      it('holds nothing once the shell has left the screen', () => {
        status.shellDisplayed(compact);
        status.shellLeft();
        want.set(true);
        TestBed.tick();
        expect(shown()).toBe(true);
      });

      it('goes at once when nothing is pressed', () => {
        want.set(true);
        TestBed.tick();
        want.set(false);
        TestBed.tick();
        expect(shown()).toBe(false);
      });
    });

    it('settles a value, not only whether it shows: held while pressed', () => {
      const want = signal<string | null>('needs-setup');
      const shown = status.settleBanner(want);
      expect(shown()).toBe('needs-setup');

      pressed.set(true);
      want.set('needs-recovery');
      TestBed.tick();
      expect(shown()).toBe('needs-setup');

      pressed.set(false);
      TestBed.tick();
      expect(shown()).toBe('needs-recovery');
    });

    it('is empty when nothing is limited and encryption needs nothing', () => {
      expect(status.attention()).toEqual([]);
      expect(status.bannerMessage()).toBe('');
    });

    it('names the live prompt', () => {
      trust.set('needs-setup');
      expect(encryption()).toEqual({
        kind: 'encryption',
        prompt: 'needs-setup',
        forecast: false,
      });
      trust.set('needs-recovery');
      expect(encryption()).toMatchObject({ prompt: 'needs-recovery' });
      trust.set('needs-verification');
      expect(encryption()).toMatchObject({ prompt: 'needs-verification' });
      trust.set('needs-setup');
      setupElsewhere.set(true);
      expect(encryption()).toMatchObject({ prompt: 'setup-elsewhere' });
    });

    describe('sign-in prompt for keys stored unencrypted', () => {
      it('asks only once key backup is on, so signing in again loses no history', () => {
        storeEncrypted.set(false);
        keyBackupActive.set(false);
        expect(kinds()).toEqual([]);
        keyBackupActive.set(null);
        expect(kinds()).toEqual([]);

        keyBackupActive.set(true);
        expect(kinds()).toEqual(['sign-in-again']);

        storeEncrypted.set(true);
        expect(kinds()).toEqual([]);
      });

      it('stays dismissed for this account in this session only', () => {
        storeEncrypted.set(false);
        status.dismissSignInAgain();
        expect(kinds()).toEqual([]);

        activeUserId.set('@b:hs');
        expect(status.attention()).toEqual([
          { kind: 'sign-in-again', accountId: '@b:hs' },
        ]);

        activeUserId.set('@a:hs');
        expect(kinds()).toEqual([]);
      });
    });

    describe('sliding sync notice', () => {
      it('lists the account that lost sliding sync until it is back', () => {
        slidingSyncLost.set(['@a:hs']);
        expect(status.attention()).toEqual([
          { kind: 'sliding-sync-lost', accountId: '@a:hs' },
        ]);

        slidingSyncLost.set([]);
        expect(kinds()).toEqual([]);
      });

      it('keeps the notice of an account moving to classic sync while another stands in', () => {
        accountIds.set(['@a:hs', '@b:hs']);
        activeUserId.set('@b:hs');
        slidingSyncLost.set(['@a:hs', '@b:hs']);

        // Restarting @b:hs leaves @a:hs active until @b:hs is live again.
        restarting.set(new Set(['@b:hs']));
        accountIds.set(['@a:hs']);
        activeUserId.set('@a:hs');
        expect(status.attention()).toEqual([
          { kind: 'sliding-sync-lost', accountId: '@b:hs' },
          { kind: 'sliding-sync-lost', accountId: '@a:hs' },
        ]);
      });
    });

    it('drops the forecast prompt when the live status is ready', () => {
      trust.set('unknown');
      forecast.set('needs-setup');
      expect(encryption()).toMatchObject({ forecast: true });

      trust.set('ready');
      forecast.set(null);
      expect(encryption()).toBeNull();
    });

    it('drops the forecast at once when Trust reports a failure, so the notice shows', () => {
      trust.set('unknown');
      forecast.set('needs-setup');
      reportTrustFailure();

      expect(kinds()).toEqual(['limited']);
      expect(status.bannerMessage()).toBe(
        'Encryption trust status is unavailable.',
      );
    });

    it('does not bring the forecast back when the trust failure notice is dismissed', () => {
      trust.set('unknown');
      forecast.set('needs-recovery');
      reportTrustFailure();
      status.dismiss(status.visibleEntries()[0]!);

      expect(kinds()).toEqual([]);
    });

    it('names the limited capability instead of counting it', () => {
      report('@a:hs', 'accounts', 'restore');
      expect(status.bannerMessage()).toBe(
        'A background Account needs attention.',
      );

      report('@a:hs', 'room-library', 'hydrate-order');
      expect(status.bannerMessage()).toBe('Limited: Accounts and Rooms.');
    });

    it('abbreviates three or more capabilities', () => {
      report('@a:hs', 'accounts', 'restore');
      report('@a:hs', 'room-library', 'hydrate-order');
      report('@a:hs', 'identity', 'presence');
      expect(status.bannerMessage()).toBe(
        'Limited: Accounts, Rooms and 1 more.',
      );
    });
  });

  /** Trust's projection failed for the active Account, as TrustLifetime reports it. */
  function reportTrustFailure(): void {
    const context = Symbol('@a:hs');
    health.presentForAccount(context, '@a:hs');
    health.report(
      healthFact({
        capability: 'trust',
        operation: 'projection',
        context,
        code: 'trust-reconciliation-failed',
      }),
      () => of({ kind: 'success' as const }),
    );
  }

  function report(
    accountId: string,
    capability: string,
    operation: string,
    recovery: CapabilityRecovery = () => of({ kind: 'success' as const }),
  ): symbol {
    const context = Symbol(accountId);
    health.presentForAccount(context, accountId);
    health.report(
      healthFact({
        capability,
        operation,
        context,
        code:
          capability === 'accounts'
            ? 'account-restore-transient-network'
            : 'room-order-storage-unavailable',
      }),
      recovery,
    );
    return context;
  }
});
