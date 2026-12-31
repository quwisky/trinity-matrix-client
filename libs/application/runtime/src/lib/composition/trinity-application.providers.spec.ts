import { APPEARANCE_PREFERENCE_DESCRIPTORS } from '@trinity/application/appearance';
import {
  ConversationRuntime,
  PRIVACY_PREFERENCE_DESCRIPTORS,
} from '@trinity/data-access/timeline';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import {
  AppLockService,
  type AppLockStatus,
} from '@trinity/data-access/app-lock';
import { NOTIFICATION_VISIBILITY } from '@trinity/data-access/notifications';
import { RAIL_UNREAD_CHATS_PREFERENCE } from '@trinity/data-access/room-library';
import {
  AppConfigService,
  ACCOUNT_REMOVAL_LAUNCHER,
  ACCOUNT_SWITCH_LAUNCHER,
  BUG_REPORT_CONFIG,
  BUG_REPORT_LAUNCHER,
  BugReportFactsService,
  CONFIG_EXPORT_VERSION,
  ExternalBrowserService,
  SessionStorageService,
  exportedKeysFor,
  type BuildInfo,
} from '@trinity/platform-native';
import {
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  inject,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef } from '@trinity/components/overlay';
import loglevel from 'loglevel';
import { MockProvider } from 'ng-mocks';
import { configureMatrixSdkLogging } from '@trinity/data-access/matrix-client';
import { PREFERENCE_STORAGE_ADAPTER } from '@trinity/runtime/preferences';
import { TranslocoService } from '@jsverse/transloco';
import { EMPTY, NEVER, lastValueFrom, of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  DEVICE_CONFIRMATION_POLICY,
  TrustDevicesService,
} from '@trinity/data-access/trust';
import {
  ADMIN_ACCESS_RECEIVER,
  AuthService,
  QR_LINK_IDENTITY_CHECK,
  QR_SIGN_IN_COMPLETION,
  QrSignInAvailability,
} from '@trinity/data-access/auth';
import {
  ACCOUNT_RESTORE,
  SERVER_SIGN_IN,
  ServerAdminSessionsService,
} from '@trinity/data-access/server-admin';
import { AccountRemovalLauncherAdapter } from './account-removal-launcher.adapter';
import { AccountSwitchLauncherAdapter } from './account-switch-launcher.adapter';
import { applicationCapabilityProviders } from './application-capability.providers';
import { ENCRYPTION_DIALOG_COMPONENTS } from '../application-dialog-loaders';
import { ReportBugLauncherAdapter } from './report-bug-launcher.adapter';
import { provideTrinityApplication } from './trinity-application.providers';
import { CapabilityHealthService } from '../capability-health.service';
import { CapabilityStatusService } from '../capability-status.service';
import { SlidingSyncFallback } from '../sliding-sync-fallback';
import { SystemStatusVisibilityService } from '../system-status-visibility.service';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
} from '@trinity/application/workspace';

/**
 * Stands in for Report a bug (feature-settings, which Application Runtime may not import):
 * it asks the root for exactly what the dialog injects and shows the report's facts.
 */
@Component({
  selector: 'trn-report-bug-probe',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<pre data-testid="report-bug-probe">{{ version() }}</pre>',
})
class ReportBugDependencyProbeComponent {
  private readonly reports = inject(BugReportFactsService);

  protected readonly version = signal('');

  constructor() {
    inject(ExternalBrowserService);
    inject(BUG_REPORT_CONFIG);
    inject(TrnDialogRef);
    this.reports.facts().subscribe((facts) => this.version.set(facts.version));
  }
}

describe('Trinity application provider composition', () => {
  it('pins portable Appearance descriptors to the Advanced config ledger', () => {
    const descriptorKeys = APPEARANCE_PREFERENCE_DESCRIPTORS.filter(
      (descriptor) => descriptor.export === 'portable',
    )
      .map((descriptor) => descriptor.persistence.key)
      .sort();
    const exportedAppearanceKeys = [
      ...exportedKeysFor('application/appearance'),
      ...exportedKeysFor('data-access/timeline'),
    ].sort();

    expect(descriptorKeys).toEqual(exportedAppearanceKeys);
  });

  it('pins portable Conversations privacy descriptors to the Advanced config ledger', () => {
    const descriptorKeys = PRIVACY_PREFERENCE_DESCRIPTORS.filter(
      (descriptor) => descriptor.export === 'portable',
    )
      .map((descriptor) => descriptor.persistence.key)
      .sort();
    const exportedPrivacyKeys = exportedKeysFor('platform-native')
      .filter((key) => key.startsWith('trinity.privacy.'))
      .sort();

    expect(descriptorKeys).toEqual(exportedPrivacyKeys);
  });

  it('pins portable Room Library descriptors to the Advanced config ledger', () => {
    const descriptorKeys = [RAIL_UNREAD_CHATS_PREFERENCE]
      .filter((descriptor) => descriptor.export === 'portable')
      .map((descriptor) => descriptor.persistence.key)
      .sort();

    expect(descriptorKeys).toEqual(
      [...exportedKeysFor('data-access/room-library')].sort(),
    );
  });

  it('imports a config that still carries the retired push gateway, ignoring it', () => {
    TestBed.configureTestingModule({
      providers: [
        ...applicationCapabilityProviders({
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
        }),
      ],
    });

    const plan = TestBed.inject(AppConfigService).validate({
      version: CONFIG_EXPORT_VERSION - 1,
      exportedAt: '2026-08-09T00:00:00.000Z',
      settings: {
        push: {
          gateway: {
            gatewayUrl: 'https://push.example/_matrix/push/v1/notify',
            appId: null,
          },
        },
      },
    });

    expect(plan.ok).toBe(true);
    expect(plan.warnings).toEqual([
      'push.gateway.gatewayUrl is not a setting this version of Trinity Chat has, so it will not be applied.',
      'push.gateway.appId is not a setting this version of Trinity Chat has, so it will not be applied.',
    ]);
    expect(plan.ok && plan.changes).toEqual([]);
  });

  it('applies the host-selected matrix-js-sdk log level at startup', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    // matrix-js-sdk's root logger, which the SDK leaves at debug.
    const sdkLogger = loglevel.getLogger('matrix');
    sdkLogger.setLevel('debug', false);

    try {
      TestBed.inject(EnvironmentInjector);

      expect(sdkLogger.getLevel()).toBe(loglevel.levels.WARN);
    } finally {
      configureMatrixSdkLogging('debug');
    }
  });

  it("keeps an input method's Escape from the page at startup", () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    TestBed.inject(EnvironmentInjector);
    const onPage = vi.fn();
    document.addEventListener('keydown', onPage);
    try {
      const press = (isComposing: boolean) =>
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            isComposing,
          }),
        );

      press(true);
      expect(onPage).not.toHaveBeenCalled();
      press(false);
      expect(onPage).toHaveBeenCalledOnce();
    } finally {
      document.removeEventListener('keydown', onPage);
      configureMatrixSdkLogging('debug');
    }
  });

  it('tells notifications nobody is looking while App lock covers the app', () => {
    const status = signal<AppLockStatus>('unknown');
    const key = { accountId: '@me:hs', roomId: '!r:hs' };
    const hidden = document.visibilityState === 'hidden';
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      TestBed.configureTestingModule({
        providers: [
          ...applicationCapabilityProviders({
            buildInfo: {} as BuildInfo,
            releaseNotes: [],
            pushConfig: null,
            languages: [{ tag: 'en', endonym: 'English' }],
          }),
          MockProvider(AppLockService, {
            status: status.asReadonly() as never,
          }),
          MockProvider(ConversationRuntime, {
            focused: signal({ key }).asReadonly() as never,
          }),
        ],
      });
      const visibility = TestBed.inject(NOTIFICATION_VISIBILITY);
      const nobody = { foreground: false, hidden, conversation: null };

      expect(visibility.snapshot()).toEqual(nobody); // not known yet: fail closed
      status.set('locked');
      expect(visibility.snapshot()).toEqual(nobody);
      status.set('unlocked');
      expect(visibility.snapshot()).toEqual({
        foreground: true,
        hidden,
        conversation: key,
      });
      status.set('off');
      expect(visibility.snapshot().conversation).toEqual(key);
    } finally {
      vi.restoreAllMocks();
      TestBed.resetTestingModule();
    }
  });

  it('offers Report a bug to the sign-in screen and System status through BUG_REPORT_LAUNCHER', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl:
            'https://github.com/quwisky/trinity-matrix-client',
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    try {
      expect(TestBed.inject(BUG_REPORT_LAUNCHER)).toBe(
        TestBed.inject(ReportBugLauncherAdapter),
      );
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('offers no Report a bug when the build names no repository', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    try {
      expect(TestBed.inject(BUG_REPORT_LAUNCHER, null)).toBeNull();
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('offers one account-removal flow to the account menu and the new-device check', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    try {
      expect(TestBed.inject(ACCOUNT_REMOVAL_LAUNCHER)).toBe(
        TestBed.inject(AccountRemovalLauncherAdapter),
      );
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('offers the new-device check a way to another signed-in account', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    try {
      expect(TestBed.inject(ACCOUNT_SWITCH_LAUNCHER)).toBe(
        TestBed.inject(AccountSwitchLauncherAdapter),
      );
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('loads the switch to classic sync on first use and shows the accounts it moves', async () => {
    const switchToClassic = vi.fn(() => of(undefined));
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
        MockProvider(CapabilityHealthService),
        MockProvider(CapabilityStatusService),
        MockProvider(SystemStatusVisibilityService),
        MockProvider(SlidingSyncFallback, {
          switching: signal(new Set(['@me:hs'])),
          switchToClassic,
        }),
      ],
    });

    try {
      const status = TestBed.inject(WORKSPACE_SYSTEM_STATUS);
      expect(status.switchingToClassic()).toEqual(new Set());

      await lastValueFrom(status.switchToClassic('@me:hs'));

      expect(switchToClassic).toHaveBeenCalledWith('@me:hs');
      expect(status.switchingToClassic()).toEqual(new Set(['@me:hs']));
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('loads the switch to classic sync as soon as the notice appears', async () => {
    const attention = signal<readonly AttentionItem[]>([]);
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
        MockProvider(CapabilityHealthService),
        MockProvider(CapabilityStatusService, {
          attention,
        }),
        MockProvider(SystemStatusVisibilityService),
        MockProvider(SlidingSyncFallback, {
          switching: signal(new Set(['@me:hs'])),
        }),
      ],
    });

    try {
      const status = TestBed.inject(WORKSPACE_SYSTEM_STATUS);
      TestBed.tick();
      await vi.dynamicImportSettled();
      expect(status.switchingToClassic()).toEqual(new Set());

      attention.set([{ kind: 'sliding-sync-lost', accountId: '@me:hs' }]);
      TestBed.tick();
      await vi.dynamicImportSettled();

      expect(status.switchingToClassic()).toEqual(new Set(['@me:hs']));
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('finishes a QR sign-in through the shared sign-in path', () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });

    try {
      expect(TestBed.inject(QR_SIGN_IN_COMPLETION)).toBe(
        TestBed.inject(AuthService),
      );
      expect(TestBed.inject(SERVER_SIGN_IN)).toBe(TestBed.inject(AuthService));
      expect(TestBed.inject(ACCOUNT_RESTORE)).toBe(
        TestBed.inject(AccountRuntimeService),
      );
      expect(TestBed.inject(ADMIN_ACCESS_RECEIVER)).toBe(
        TestBed.inject(ServerAdminSessionsService),
      );
      expect(TestBed.inject(QR_LINK_IDENTITY_CHECK)).toBe(
        TestBed.inject(TrustDevicesService),
      );
      expect(TestBed.inject(QrSignInAvailability)).toBeTruthy();
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('offers the debug skip only where the host asks for it', () => {
    const base = {
      routes: [],
      pushConfig: null,
      languages: [{ tag: 'en', endonym: 'English' }],
      matrixSdkLogLevel: 'warn' as const,
      issueRepositoryUrl: null,
      buildInfo: {} as BuildInfo,
      releaseNotes: [],
      dialogLoaders: {
        settings: () => NEVER,
        encryption: { unlock: () => NEVER, verify: () => NEVER },
        reportBug: () => NEVER,
        whatsNew: () => NEVER,
        addToImagePack: () => NEVER,
        imagePackEditor: () => NEVER,
      },
    };
    for (const [options, allowSkip] of [
      [base, false],
      [{ ...base, deviceConfirmation: { allowSkip: true } }, true],
    ] as const) {
      TestBed.configureTestingModule({
        providers: [provideTrinityApplication(options)],
      });
      try {
        expect(TestBed.inject(DEVICE_CONFIRMATION_POLICY)).toEqual({
          allowSkip,
        });
      } finally {
        TestBed.resetTestingModule();
        configureMatrixSdkLogging('debug');
      }
    }
  });

  it('hands over an encryption dialog only once the crypto texts have loaded', () => {
    class UnlockDialog {}
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl: null,
          buildInfo: {} as BuildInfo,
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => of(UnlockDialog), verify: () => NEVER },
            reportBug: () => NEVER,
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
      ],
    });
    try {
      const texts = new Subject<Record<string, string>>();
      const load = vi
        .spyOn(TestBed.inject(TranslocoService), 'load')
        .mockReturnValue(texts);
      const loaded = vi.fn();

      TestBed.inject(ENCRYPTION_DIALOG_COMPONENTS).unlock().subscribe(loaded);

      expect(load).toHaveBeenCalledWith('crypto/en');
      expect(loaded).not.toHaveBeenCalled();

      texts.next({});

      expect(loaded).toHaveBeenCalledWith(UnlockDialog);

      // Transloco ends a failed load without a value; the open must fail, not go ahead.
      load.mockReturnValue(EMPTY);
      const failed = vi.fn();
      TestBed.inject(ENCRYPTION_DIALOG_COMPONENTS)
        .unlock()
        .subscribe({ next: loaded, error: failed });

      expect(loaded).toHaveBeenCalledTimes(1);
      expect(failed).toHaveBeenCalled();
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });

  it('opens Report a bug signed out, with everything it needs from the root injector', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideTrinityApplication({
          routes: [],
          pushConfig: null,
          languages: [{ tag: 'en', endonym: 'English' }],
          matrixSdkLogLevel: 'warn',
          issueRepositoryUrl:
            'https://github.com/quwisky/trinity-matrix-client',
          buildInfo: { version: '1.2.3', commit: 'abc1234', builtAt: '' },
          releaseNotes: [],
          dialogLoaders: {
            settings: () => NEVER,
            encryption: { unlock: () => NEVER, verify: () => NEVER },
            reportBug: () => of(ReportBugDependencyProbeComponent),
            whatsNew: () => NEVER,
            addToImagePack: () => NEVER,
            imagePackEditor: () => NEVER,
          },
        }),
        {
          provide: PREFERENCE_STORAGE_ADAPTER,
          useValue: {
            read: () => of({ kind: 'missing' } as const),
            write: () => of({ kind: 'completed' } as const),
          },
        },
        // Signed out: the account registry is empty.
        MockProvider(SessionStorageService, {
          snapshot: () => of({ activeAccountId: null, accounts: [] }),
        }),
      ],
    });

    try {
      TestBed.inject(EnvironmentInjector);
      // The dialog waits for its text file, which no server provides here.
      vi.spyOn(TestBed.inject(TranslocoService), 'load').mockReturnValue(
        of({}),
      );
      TestBed.inject(BUG_REPORT_LAUNCHER).open();
      await vi.waitFor(() => {
        expect(
          document.querySelector('[data-testid="report-bug-probe"]')
            ?.textContent,
        ).toBe('Trinity Chat v1.2.3 · abc1234');
      });
    } finally {
      TestBed.resetTestingModule();
      configureMatrixSdkLogging('debug');
    }
  });
});
