import {
  signal,
  type EnvironmentProviders,
  type Provider,
  type Type,
} from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  AppearanceEffects,
  provideAppearancePreferences,
} from '@trinity/application/appearance';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { AvatarComponent } from '@trinity/components/generic-content';
import { provideTrnIcons } from '@trinity/components/foundations';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnSettingsGroupComponent,
  TrnSettingsParts,
  TrnToastService,
} from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { AppLockService } from '@trinity/data-access/app-lock';
import { AuthService, QrSignInService } from '@trinity/data-access/auth';
import {
  AccountIdentitiesService,
  IdentityPresenceService,
  IgnoredUsersService,
  IdentityService,
  type IdentityProfile,
} from '@trinity/data-access/identity';
import { GifSettingsService } from '@trinity/data-access/gif';
import { HomeserverInfoService } from '@trinity/data-access/homeserver';
import { ImagePackManagementService } from '@trinity/data-access/media';
import {
  KeywordRulesService,
  MentionIndexService,
  NotificationSoundService,
  PushRulesService,
  ReactionNotificationSettingsService,
  provideMentionInboxPreferences,
} from '@trinity/data-access/notifications';
import {
  InvitePermissionService,
  SpaceRoomOrderService,
  provideRoomLibraryPreferences,
} from '@trinity/data-access/room-library';
import { ServerAdminAccessService } from '@trinity/data-access/server-admin';
import {
  CONVERSATION_PRIVACY_PREFERENCES,
  UrlPreviewService,
  provideConversationPrivacyPreferences,
} from '@trinity/data-access/timeline';
import {
  TrustDevicesService,
  TrustService,
  type DeviceInfo,
} from '@trinity/data-access/trust';
import {
  ACCOUNT_DELETION_LAUNCHER,
  AppConfigService,
  BUG_REPORT_CONFIG,
  BUILD_INFO,
  ExternalBrowserService,
  FeatureFlagsService,
  PrivacySettingsService,
  SystemLineSettingsService,
  providePrivacyPreferenceSet,
} from '@trinity/platform-native';
import { PREFERENCE_STORAGE_ADAPTER } from '@trinity/runtime/preferences';
import { HostFileExportService } from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { desktopBridgeFixture, render } from '@trinity/testing';
import { MockComponent, MockProvider } from 'ng-mocks';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ContactAddressesWorkflow,
  IdentityServerService,
} from '@trinity/data-access/contact-addresses';
import { TranslocoService } from '@jsverse/transloco';
import { NEVER, of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { SETTINGS_SECTIONS } from './settings-sections';

/**
 * Drift guard: the parts a section declares in SETTINGS_SECTIONS (which search and the
 * nav read without rendering anything) must be exactly the groups the section renders.
 *
 * Each section is rendered under the conditions that give its FULL group list: Appearance
 * needs the desktop bridge for its Window group. Groups that stay conditional must be
 * declared anyway and documented in the design spec.
 */

const STORAGE = {
  provide: PREFERENCE_STORAGE_ADAPTER,
  useValue: {
    read: () => of({ kind: 'missing' }),
    write: () => of({ kind: 'completed' }),
  },
};
const FILE_EXPORT = MockProvider(HostFileExportService, {
  support: () => of({ kind: 'supported' } as const),
});

interface Setup {
  readonly providers: readonly (Provider | EnvironmentProviders)[];
  readonly imports?: readonly Type<unknown>[];
}

function device(id: string, state: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    id,
    displayName: id,
    lastSeenTs: null,
    lastSeenIp: null,
    isCurrent: false,
    isVerified: false,
    ...state,
  };
}

const SETUPS: Record<string, () => Setup> = {
  profile: () => ({
    imports: [MockComponent(AvatarComponent)],
    providers: [
      MockProvider(IdentityService, {
        profile: signal<IdentityProfile | null>(null).asReadonly(),
        activeUserId: signal('@me:hs').asReadonly(),
        load: () =>
          of({ userId: '@me:hs', displayName: 'Me', avatarMxc: null }),
        supportsTimeZone: () => of(false),
      }),
      MockProvider(IdentityPresenceService, {
        myPresence: signal('online' as const).asReadonly(),
        myStatusMessage: signal('').asReadonly(),
        presenceFailed: signal(false).asReadonly(),
      }),
      MockProvider(PrivacySettingsService),
    ],
  }),
  devices: () => ({
    providers: [
      MockProvider(TrustDevicesService, {
        // One per group: this device, one to check and a verified one.
        devices: signal([
          device('THIS', { isCurrent: true, isVerified: true }),
          device('CHECK'),
          device('OTHER', { isVerified: true }),
        ]),
        canShareSecrets: signal(false),
        list: () => of([]),
      }),
      MockProvider(TrnAlertService),
      MockProvider(TrnSurfaceService),
      MockProvider(WorkspaceApplicationSurfaceService),
      MockProvider(QrSignInService),
    ],
  }),
  account: () => ({
    providers: [
      MockProvider(AuthService, {
        accountManagementFor: () => of({ kind: 'legacy' } as const),
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal('@me:hs').asReadonly(),
      }),
      MockProvider(TrnToastService),
      MockProvider(ExternalBrowserService),
      // The phone group renders only once the addresses have loaded.
      MockProvider(ContactAddressesWorkflow, {
        load: () => of({ kind: 'loaded', addresses: [], canChange: true }),
      }),
      MockProvider(IdentityServerService, {
        choice: () => of({ kind: 'none' } as const),
      }),
      {
        provide: ACCOUNT_DELETION_LAUNCHER,
        useValue: { plan: () => of({ kind: 'in-app' } as const) },
      },
    ],
  }),
  security: () => ({
    providers: [
      MockProvider(TrustService, {
        health: signal({
          availability: 'unavailable',
          current: null,
          stale: null,
        } as const).asReadonly(),
        status: signal('unknown' as const).asReadonly(),
        keyBackupActive: signal(null).asReadonly(),
        thisDeviceVerified: signal(null).asReadonly(),
        recoverySetupElsewhere: signal(false).asReadonly(),
      }),
      MockProvider(WorkspaceApplicationSurfaceService),
      MockProvider(TrnAlertService),
      MockProvider(TrnToastService),
      FILE_EXPORT,
      // The App lock group renders on a host that keeps a PIN (every app but the web).
      MockProvider(AppLockService, {
        appName: 'Trinity Chat',
        offered: signal(true).asReadonly(),
        enabled: signal(false).asReadonly(),
        lockAfter: signal('1m' as const).asReadonly(),
        pinState: signal('not-set' as const).asReadonly(),
        support: signal({
          system: { kind: 'available', biometry: 'face' },
          pin: { kind: 'available', set: false, nextAttemptAt: null },
        } as const).asReadonly(),
        refreshSupport: () => NEVER,
      } as never),
    ],
  }),
  appearance: () => {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({
        capabilities: {
          titleBar: {
            getSystemTitleBar: async () => ({ saved: false, active: false }),
            setSystemTitleBar: async () => ({ kind: 'completed' as const }),
            relaunch: () => undefined,
          },
        },
      });
    return {
      providers: [
        provideAppearancePreferences(),
        provideRoomLibraryPreferences(),
        STORAGE,
        MockProvider(AppearanceEffects, {
          resolved: signal(undefined).asReadonly(),
          run: () => NEVER,
        }),
        MockProvider(SystemLineSettingsService, {
          showMembership: signal(true),
          showProfile: signal(true),
          showRoomChanges: signal(true),
        }),
        MockProvider(SpaceRoomOrderService, {
          defaultMode: signal('recent' as const).asReadonly(),
        }),
      ],
    };
  },
  notifications: () => ({
    providers: [
      MockProvider(PushRulesService, {
        toggles: [],
        revision: signal(0).asReadonly(),
      }),
      MockProvider(NotificationSoundService, {
        enabled: signal(true).asReadonly(),
        connect: () => undefined,
        disconnect: () => undefined,
      }),
      MockProvider(ReactionNotificationSettingsService, {
        enabled: signal(false).asReadonly(),
        connect: () => undefined,
        disconnect: () => undefined,
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>('@me:hs').asReadonly(),
      }),
      MockProvider(KeywordRulesService, {
        keywords: () => [],
        hasLoaded: () => true,
      }),
      provideMentionInboxPreferences(),
      STORAGE,
      MockProvider(MentionIndexService, {
        deleteFailed: signal(false).asReadonly(),
      }),
      MockProvider(TrnToastService),
      MockProvider(TrnSurfaceService),
    ],
  }),
  // Invites renders only where the server enforces invite blocking.
  privacy: () => ({
    providers: [
      provideConversationPrivacyPreferences(),
      providePrivacyPreferenceSet(CONVERSATION_PRIVACY_PREFERENCES),
      STORAGE,
      MockProvider(UrlPreviewService, { supported: signal(null) }),
      MockProvider(InvitePermissionService, {
        supported: signal<boolean | null>(true).asReadonly(),
        blocked: signal(false).asReadonly(),
        runProjection: () => NEVER,
      }),
      MockProvider(IgnoredUsersService, {
        ignoredUsers: signal([]).asReadonly(),
        runProjection: () => NEVER,
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>('@me:hs').asReadonly(),
        accountIds: signal<readonly string[]>(['@me:hs']).asReadonly(),
      }),
      MockProvider(TrnToastService),
    ],
  }),
  server: () => ({
    providers: [
      {
        provide: BUILD_INFO,
        useValue: { version: '9.9.9', commit: 'abc1234', builtAt: '' },
      },
      MockProvider(MatrixClientService, {
        accountIds: signal<readonly string[]>(['@me:hs']).asReadonly(),
      }),
      MockProvider(HomeserverInfoService, {
        infos: signal(new Map()).asReadonly(),
        load: () => of(undefined),
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: (userId: string) => ({
          userId,
          displayName: userId,
          avatarMxc: null,
        }),
      }),
      MockProvider(FeatureFlagsService, { serverAdmin: signal(false) }),
      MockProvider(ServerAdminAccessService),
    ],
  }),
  gifs: () => ({
    providers: [
      MockProvider(GifSettingsService, {
        provider: signal('klipy' as const).asReadonly(),
        apiKey: signal('').asReadonly(),
        configured: signal(false).asReadonly(),
        migratedFrom: signal(null).asReadonly(),
      }),
    ],
  }),
  stickers: () => ({
    providers: [
      {
        provide: ImagePackManagementService,
        useValue: {
          installed: signal([]).asReadonly(),
          connect: () => undefined,
          disconnect: () => undefined,
        },
      },
      MockProvider(TrnAlertService),
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap({}) } },
      },
    ],
  }),
  shortcuts: () => ({
    providers: [MockProvider(TrnAlertService), MockProvider(TrnToastService)],
  }),
  about: () => ({
    providers: [
      {
        provide: BUILD_INFO,
        useValue: { version: '1.0.0', commit: 'abc1234', builtAt: '' },
      },
    ],
  }),
  experimental: () => ({
    providers: [
      MockProvider(FeatureFlagsService, {
        deferMediaWhileScrolling: signal(false),
        flingPlaceholders: signal(false),
        slidingSync: signal(false),
        richTextComposer: signal(false),
      }),
    ],
  }),
  advanced: () => ({
    providers: [
      MockProvider(AppConfigService, { exportJson: () => '{"version":1}' }),
      {
        provide: BUG_REPORT_CONFIG,
        useValue: { issueRepositoryUrl: 'https://github.com/o/r' },
      },
      MockProvider(TrnAlertService),
      MockProvider(TrnToastService),
      FILE_EXPORT,
    ],
  }),
};

describe('SETTINGS_SECTIONS parts', () => {
  afterEach(() => {
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  it('has a render setup for every section', () => {
    expect(Object.keys(SETUPS).sort()).toEqual(
      SETTINGS_SECTIONS.map((section) => section.path).sort(),
    );
  });

  it('lists the parts of Account in page order, without chips', () => {
    const account = SETTINGS_SECTIONS.find(({ path }) => path === 'account');

    expect(account?.parts).toEqual([
      {
        id: 'change-password',
        labelKey: 'settings.account.password.change',
      },
      { id: 'email-addresses', labelKey: 'settings.account.emails.title' },
      { id: 'phone-numbers', labelKey: 'settings.account.phones.title' },
      { id: 'identity-server', labelKey: 'settings.account.emails.findingYou' },
      { id: 'delete-account', labelKey: 'settings.account.delete.title' },
    ]);
    expect(account?.chips).toBe(false);
  });

  it.each(SETTINGS_SECTIONS.map((section) => [section.path, section] as const))(
    'declares the groups %s renders',
    async (path, section) => {
      const setup = SETUPS[path]();
      const parts = new TrnSettingsParts();
      const { fixture } = await render(section.component, {
        imports: [...(setup.imports ?? [])],
        providers: [
          provideI18nTesting(['common', 'settings']),
          provideTrnIcons(),
          { provide: TrnSettingsParts, useValue: parts },
          ...setup.providers,
        ],
      });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const rendered = parts.parts().map((part) => part.id);
      expect(rendered).toEqual(section.parts.map((part) => part.id));
      // A translated title has another slug: the id must be given, never derived from it.
      expect(
        fixture.debugElement
          .queryAll(By.directive(TrnSettingsGroupComponent))
          .map((group) => group.componentInstance as TrnSettingsGroupComponent)
          .filter((group) => group.title())
          .map((group) => group.partId()),
      ).toEqual(rendered);
      // Labels shown in search are the headings people see in the page.
      if (section.parts.length) {
        expect(parts.parts().map((part) => part.label)).toEqual(
          section.parts.map((part) =>
            TestBed.inject(TranslocoService).translate(part.labelKey),
          ),
        );
      }
    },
  );
});
