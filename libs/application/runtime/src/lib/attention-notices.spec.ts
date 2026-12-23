import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustService,
  TrustSlotForecastService,
  type SlotForecast,
  type TrustStatus,
} from '@trinity/data-access/trust';
import { BUILD_INFO } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApplicationRuntimeService } from './application-runtime.service';
import { CapabilityHealthService } from './capability-health.service';
import { CapabilityStatusService } from './capability-status.service';
import { PointerPressService } from './pointer-press.service';
import { healthFact } from './testing/capability-health.fixture';

describe('AttentionNotices', () => {
  let health: CapabilityHealthService;
  let status: CapabilityStatusService;
  let trust: WritableSignal<TrustStatus>;
  let setupElsewhere: WritableSignal<boolean>;
  let forecast: WritableSignal<SlotForecast | null>;
  let storeEncrypted: WritableSignal<boolean | null>;
  let activeUserId: WritableSignal<string | null>;
  let accountIds: WritableSignal<readonly string[]>;
  let slidingSyncLost: WritableSignal<readonly string[]>;
  let restarting: WritableSignal<ReadonlySet<string>>;
  let suspended: WritableSignal<readonly string[]>;

  beforeEach(() => {
    trust = signal<TrustStatus>('ready');
    setupElsewhere = signal(false);
    forecast = signal<SlotForecast | null>(null);
    storeEncrypted = signal<boolean | null>(true);
    activeUserId = signal<string | null>('@a:hs');
    accountIds = signal<readonly string[]>(['@a:hs']);
    slidingSyncLost = signal<readonly string[]>([]);
    restarting = signal<ReadonlySet<string>>(new Set());
    suspended = signal<readonly string[]>([]);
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
            keyBackupActive: signal(true),
          },
        },
        {
          provide: MatrixClientService,
          useValue: {
            activeUserId,
            accountIds,
            slidingSyncLost,
            suspended,
            restarting,
            cryptoStoreEncrypted: storeEncrypted,
          },
        },
        { provide: PointerPressService, useValue: { pressed: signal(false) } },
        { provide: TrustSlotForecastService, useValue: { forecast } },
        {
          provide: ApplicationRuntimeService,
          useValue: {
            state: signal({ phase: 'ready', attempt: 0, settlements: [] }),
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
              displayName: id,
              avatarMxc: null,
            }),
          },
        },
      ],
    });
    health = TestBed.inject(CapabilityHealthService);
    status = TestBed.inject(CapabilityStatusService);
  });

  afterEach(() => TestBed.resetTestingModule());

  const kinds = () => status.attention().map((item) => item.kind);

  it('orders encryption, sign-in-again, each lost account (restarting, active, others), limited', () => {
    accountIds.set(['@a:hs', '@b:hs', '@c:hs']);
    activeUserId.set('@a:hs');
    restarting.set(new Set(['@c:hs']));
    slidingSyncLost.set(['@b:hs', '@a:hs', '@c:hs']);
    trust.set('needs-recovery');
    storeEncrypted.set(false);
    report();

    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-recovery', forecast: false },
      { kind: 'sign-in-again', accountId: '@a:hs' },
      { kind: 'sliding-sync-lost', accountId: '@c:hs' },
      { kind: 'sliding-sync-lost', accountId: '@a:hs' },
      { kind: 'sliding-sync-lost', accountId: '@b:hs' },
      { kind: 'limited', message: status.bannerMessage() },
    ]);
  });

  it('lists a suspended account for as long as the client says it is', () => {
    suspended.set(['@a:hs']);

    expect(status.attention()).toEqual([
      { kind: 'account-suspended', accountId: '@a:hs' },
    ]);

    suspended.set([]);

    expect(status.attention()).toEqual([]);
  });

  it('lists every undismissed lost account, not just one', () => {
    accountIds.set(['@a:hs', '@b:hs']);
    slidingSyncLost.set(['@a:hs', '@b:hs']);
    expect(status.attention()).toEqual([
      { kind: 'sliding-sync-lost', accountId: '@a:hs' },
      { kind: 'sliding-sync-lost', accountId: '@b:hs' },
    ]);
  });

  it('drops a dismissed lost account and keeps the other', () => {
    accountIds.set(['@a:hs', '@b:hs']);
    slidingSyncLost.set(['@a:hs', '@b:hs']);
    status.dismissSlidingSyncLost('@a:hs');
    expect(status.attention()).toEqual([
      { kind: 'sliding-sync-lost', accountId: '@b:hs' },
    ]);
  });

  it('marks an encryption item from the forecast as forecast: true until live status confirms', () => {
    trust.set('unknown');
    forecast.set('needs-setup');
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-setup', forecast: true },
    ]);

    trust.set('needs-setup');
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-setup', forecast: false },
    ]);
  });

  it('drops the forecast at once when trust reports a projection failure', () => {
    trust.set('unknown');
    forecast.set('needs-setup');
    expect(kinds()).toEqual(['encryption']);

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

    expect(kinds()).toEqual(['limited']);
  });

  it('shows setup-elsewhere and a limited capability together', () => {
    trust.set('needs-setup');
    setupElsewhere.set(true);
    report();
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'setup-elsewhere', forecast: false },
      { kind: 'limited', message: status.bannerMessage() },
    ]);
  });

  it('omits the encryption item for a dismissed prompt kind; a new kind shows again', () => {
    trust.set('needs-setup');
    status.dismissEncryption('needs-setup');
    expect(kinds()).toEqual([]);

    trust.set('needs-verification');
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-verification', forecast: false },
    ]);
  });

  it('dismisses the kind on screen, not a live kind that replaced it', () => {
    trust.set('needs-recovery');
    status.dismissEncryption('needs-setup');
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-recovery', forecast: false },
    ]);
  });

  it('limited carries bannerMessage; blocking problems are not in the list', () => {
    report();
    expect(status.attention()).toEqual([
      { kind: 'limited', message: status.bannerMessage() },
    ]);
    expect(status.bannerMessage()).not.toBe('');

    reportHostBlocked();
    expect(kinds()).toEqual([]);
  });

  it('blockingMessage is bannerMessage while a blocking problem exists, else null', () => {
    expect(status.blockingMessage()).toBeNull();
    report();
    expect(status.blockingMessage()).toBeNull();

    reportHostBlocked();
    expect(status.blockingMessage()).toBe(status.bannerMessage());
    expect(status.blockingMessage()).not.toBe('');
  });

  it('dismissLimited dismisses every non-blocking problem shown', () => {
    report();
    status.dismissLimited();
    expect(kinds()).toEqual([]);
  });

  it('dismissLimited keeps a blocking problem', () => {
    reportHostBlocked();
    status.dismissLimited();
    expect(status.blockingMessage()).not.toBeNull();
  });

  it('still lists an encryption item while a blocking problem exists', () => {
    trust.set('needs-setup');
    reportHostBlocked();
    expect(status.attention()).toEqual([
      { kind: 'encryption', prompt: 'needs-setup', forecast: false },
    ]);
  });

  it('drops a dismissed sign-in-again from the list', () => {
    storeEncrypted.set(false);
    expect(kinds()).toEqual(['sign-in-again']);
    status.dismissSignInAgain();
    expect(kinds()).toEqual([]);
  });

  function report(): void {
    const context = Symbol('@a:hs');
    health.presentForAccount(context, '@a:hs');
    health.report(
      healthFact({
        capability: 'accounts',
        operation: 'restore',
        context,
        code: 'account-restore-transient-network',
      }),
      () => of({ kind: 'success' as const }),
    );
  }

  function reportHostBlocked(): void {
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
  }
});
