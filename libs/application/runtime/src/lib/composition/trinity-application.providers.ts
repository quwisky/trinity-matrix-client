import { provideHttpClient } from '@angular/common/http';
import {
  ErrorHandler,
  Injector,
  computed,
  effect,
  inject,
  makeEnvironmentProviders,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal,
  type EnvironmentProviders,
  type Signal,
} from '@angular/core';
import {
  provideRouter,
  withDisabledInitialNavigation,
  withPreloading,
  withRouterConfig,
  type Routes,
} from '@angular/router';
import {
  WORKSPACE_APPLICATION_SURFACE_PRESENTER,
  WORKSPACE_SYSTEM_STATUS,
  type BannerPrompt,
  type SlotForecast as WorkspaceSlotForecast,
  type WorkspaceSystemStatus,
} from '@trinity/application/workspace';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideTrnOverlayDefaults } from '@trinity/components/overlay';
import {
  provideMatrixSdkLogging,
  type MatrixSdkLogLevel,
} from '@trinity/data-access/matrix-client';
import { TranslocoService } from '@jsverse/transloco';
import {
  ADD_TO_IMAGE_PACK_DIALOG,
  IMAGE_PACK_EDITOR,
} from '@trinity/data-access/media';
import type { PushConfig } from '@trinity/data-access/notifications';
import type { Translation } from '@jsverse/transloco';
import {
  EMPTY,
  catchError,
  defer,
  forkJoin,
  map,
  switchMap,
  take,
  throwIfEmpty,
} from 'rxjs';
import {
  resolveI18nScopes,
  type SupportedLanguage,
} from '@trinity/runtime/i18n';
import {
  WHATS_NEW_LAUNCHER,
  type ReleaseNote,
} from '@trinity/data-access/whats-new';
import {
  DEVICE_CONFIRMATION_POLICY,
  type DeviceConfirmationPolicy,
  type SlotForecast as TrustSlotForecast,
} from '@trinity/data-access/trust';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ACCOUNT_REMOVAL_LAUNCHER,
  ACCOUNT_SWITCH_LAUNCHER,
  BUG_REPORT_LAUNCHER,
  TrinityErrorHandler,
  type BuildInfo,
  provideCapacitorPreferenceStorage,
  provideHostCapabilities,
} from '@trinity/platform-native';
import { APPLICATION_RUNTIME_ADAPTER } from '../application-runtime.adapter';
import {
  ENCRYPTION_DIALOG_COMPONENTS,
  REPORT_BUG_DIALOG_COMPONENT,
  WHATS_NEW_DIALOG_COMPONENT,
  SETTINGS_DIALOG_COMPONENT,
  type ApplicationDialogLoader,
  type EncryptionDialogLoaders,
} from '../application-dialog-loaders';
import { applicationCapabilityProviders } from './application-capability.providers';
import { appLockProviders } from './app-lock.providers';
import { provideSlidingSyncFocus } from './sliding-sync-focus';
import { trinityBugReportProviders } from './bug-report.providers';
import { PreloadAfterFirstNavigation } from './preload-after-first-navigation.strategy';
import { AccountDeletionLauncherAdapter } from './account-deletion-launcher.adapter';
import { AccountRemovalLauncherAdapter } from './account-removal-launcher.adapter';
import { AccountSwitchLauncherAdapter } from './account-switch-launcher.adapter';
import { ReportBugLauncherAdapter } from './report-bug-launcher.adapter';
import { WhatsNewLauncherAdapter } from './whats-new-launcher.adapter';
import { TrinityApplicationRuntimeAdapter } from './trinity-application-runtime.adapter';
import { WorkspaceApplicationSurfacePresenterAdapter } from './workspace-application-surface.presenter';
import { CapabilityHealthService } from '../capability-health.service';
import { CapabilityStatusService } from '../capability-status.service';
import { SystemStatusVisibilityService } from '../system-status-visibility.service';
import type { SlidingSyncFallback } from '../sliding-sync-fallback';

export interface TrinityApplicationDialogLoaders {
  readonly settings: ApplicationDialogLoader;
  readonly encryption: EncryptionDialogLoaders;
  /** Report a bug, for the sign-in screen and System status. */
  readonly reportBug: ApplicationDialogLoader;
  /** The What's new dialog, opened once after an update and from Settings. */
  readonly whatsNew: ApplicationDialogLoader;
  /** "Add to your emoji", for features that cannot import Settings. */
  readonly addToImagePack: ApplicationDialogLoader;
  /** The emoji pack grid, for room settings, which cannot import Settings. */
  readonly imagePackEditor: ApplicationDialogLoader;
}

export interface TrinityApplicationProviderOptions {
  readonly routes: Routes;
  readonly pushConfig: PushConfig | null;
  /** The languages this build ships; the development build adds the `en-XA` pseudo-locale. */
  readonly languages: readonly SupportedLanguage[];
  /**
   * The app's `assets/i18n/common/en.json`, bundled so the screens that show before, or
   * without, the translation file read in English.
   */
  readonly commonEnglish?: Translation;
  /** matrix-js-sdk console verbosity; applied before any client is created. */
  readonly matrixSdkLogLevel: MatrixSdkLogLevel;
  /**
   * GitHub repository for Report a bug, from Settings › Advanced, the sign-in screen and
   * System status; null leaves GitHub out.
   */
  readonly issueRepositoryUrl: string | null;
  readonly buildInfo: BuildInfo;
  /** Bundled release notes, newest first; omitted means no What's new dialog. */
  readonly releaseNotes: readonly ReleaseNote[];
  readonly dialogLoaders: TrinityApplicationDialogLoaders;
  /** The new-device check's build policy; left out, no build offers the debug skip. */
  readonly deviceConfirmation?: DeviceConfirmationPolicy;
}

/**
 * The dialogs focus a heading or a field as they open, which a template still waiting for
 * its translation file does not have yet.
 */
function withCryptoTexts(
  loader: ApplicationDialogLoader,
  injector: Injector,
): ApplicationDialogLoader {
  return () => {
    const transloco = injector.get(TranslocoService);
    // A load that fails ends without a value. It must fail the open instead: the dialog
    // would otherwise open empty, with no button to close it.
    const texts = transloco
      .load(`crypto/${transloco.getActiveLang()}`)
      .pipe(take(1), throwIfEmpty());
    return forkJoin([loader(), texts]).pipe(map(([component]) => component));
  };
}

/** `A` when the two unions have exactly the same members; `never` otherwise. */
type SameUnion<A, B> = [A] extends [B] ? ([B] extends [A] ? A : never) : never;

/**
 * Compose the host-neutral Trinity application behind one deep provider interface.
 *
 * Host projects select environment values, routes, lazy features and deployment adapters;
 * Application Runtime owns product startup, session streams and cross-capability bindings.
 */
export function provideTrinityApplication(
  options: TrinityApplicationProviderOptions,
): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideMatrixSdkLogging(options.matrixSdkLogLevel),
    ...trinityBugReportProviders({
      issueRepositoryUrl: options.issueRepositoryUrl,
    }),
    provideZonelessChangeDetection(),
    provideHostCapabilities(),
    provideHttpClient(),
    provideCapacitorPreferenceStorage(),
    ...applicationCapabilityProviders(options),
    appLockProviders(),
    provideSlidingSyncFocus(),
    provideTrnIcons(),
    provideBrowserGlobalErrorListeners(),
    { provide: ErrorHandler, useClass: TrinityErrorHandler },
    provideTrnOverlayDefaults(),
    provideRouter(
      options.routes,
      withDisabledInitialNavigation(),
      withPreloading(PreloadAfterFirstNavigation),
      withRouterConfig({ canceledNavigationResolution: 'computed' }),
    ),
    TrinityApplicationRuntimeAdapter,
    {
      provide: APPLICATION_RUNTIME_ADAPTER,
      useExisting: TrinityApplicationRuntimeAdapter,
    },
    WorkspaceApplicationSurfacePresenterAdapter,
    {
      provide: WORKSPACE_APPLICATION_SURFACE_PRESENTER,
      useExisting: WorkspaceApplicationSurfacePresenterAdapter,
    },
    {
      provide: WORKSPACE_SYSTEM_STATUS,
      useFactory: (): WorkspaceSystemStatus => {
        const health = inject(CapabilityHealthService);
        const visibility = inject(SystemStatusVisibilityService);
        const status = inject(CapabilityStatusService);
        const injector = inject(Injector);
        const errors = inject(ErrorHandler);
        const loaded = signal<SlidingSyncFallback | null>(null);
        let chunk: Promise<SlidingSyncFallback> | undefined;
        // A failed fetch is forgotten so the next press retries.
        const load = (): Promise<SlidingSyncFallback> =>
          (chunk ??= import('../sliding-sync-fallback')
            .then((module) => {
              const instance = injector.get(module.SlidingSyncFallback);
              loaded.set(instance);
              return instance;
            })
            .catch((error: unknown) => {
              chunk = undefined;
              throw error;
            }));
        // Rare, so it loads when the notice appears rather than at startup.
        effect(() => {
          if (
            status.attention().some((item) => item.kind === 'sliding-sync-lost')
          )
            load().catch(() => undefined);
        });
        const fallback = defer(load);
        return {
          hasProblems: computed(() => health.problems().length > 0),
          bannerSlot: status.bannerSlot,
          bannerSlotReserved: status.bannerSlotReserved,
          // Fails to compile when the port's prompt kinds and Trust's diverge.
          bannerPrompt: status.bannerPrompt satisfies Signal<
            | (BannerPrompt & {
                readonly kind: SameUnion<
                  TrustSlotForecast,
                  WorkspaceSlotForecast
                >;
              })
            | null
          >,
          announcedPrompt: status.announcedPrompt,
          attention: status.attention,
          blockingMessage: status.blockingMessage,
          dismissLimited: () => status.dismissLimited(),
          slidingSyncLostAccount: status.slidingSyncLostAccount,
          switchingToClassic: computed(
            () => loaded()?.switching() ?? new Set<string>(),
          ),
          switchToClassic: (userId) =>
            fallback.pipe(
              switchMap((instance) => instance.switchToClassic(userId)),
              catchError((error: unknown) => {
                errors.handleError(error);
                return EMPTY;
              }),
            ),
          restartApp: () =>
            fallback.pipe(switchMap((instance) => instance.restartApp())),
          shellDisplayed: (compact) => status.shellDisplayed(compact),
          shellLeft: () => status.shellLeft(),
          releaseLateBanners: () => status.releaseLateBanners(),
          settleBanner: (want, urgent) => status.settleBanner(want, urgent),
          dismissEncryption: () => status.dismissEncryption(),
          dismissSignInAgain: () => status.dismissSignInAgain(),
          dismissSlidingSyncLost: (userId) =>
            status.dismissSlidingSyncLost(userId),
          show: () => visibility.show(),
        };
      },
    },
    {
      provide: SETTINGS_DIALOG_COMPONENT,
      useFactory: () => withSettingsText(options.dialogLoaders.settings),
    },
    {
      provide: ENCRYPTION_DIALOG_COMPONENTS,
      useFactory: () => {
        const injector = inject(Injector);
        const { unlock, verify } = options.dialogLoaders.encryption;
        return {
          unlock: withCryptoTexts(unlock, injector),
          verify: withCryptoTexts(verify, injector),
        };
      },
    },
    {
      provide: REPORT_BUG_DIALOG_COMPONENT,
      useFactory: () => withSettingsText(options.dialogLoaders.reportBug),
    },
    // Without a repository Report a bug has nothing to do, so every entry point hides.
    ...(options.issueRepositoryUrl === null
      ? []
      : [
          {
            provide: BUG_REPORT_LAUNCHER,
            useExisting: ReportBugLauncherAdapter,
          },
        ]),
    {
      provide: ADD_TO_IMAGE_PACK_DIALOG,
      useFactory: () => withSettingsText(options.dialogLoaders.addToImagePack),
    },
    {
      provide: IMAGE_PACK_EDITOR,
      useFactory: () => withSettingsText(options.dialogLoaders.imagePackEditor),
    },
    {
      provide: WHATS_NEW_DIALOG_COMPONENT,
      useValue: options.dialogLoaders.whatsNew,
    },
    { provide: WHATS_NEW_LAUNCHER, useExisting: WhatsNewLauncherAdapter },
    {
      provide: ACCOUNT_REMOVAL_LAUNCHER,
      useExisting: AccountRemovalLauncherAdapter,
    },
    {
      provide: ACCOUNT_DELETION_LAUNCHER,
      useExisting: AccountDeletionLauncherAdapter,
    },
    {
      provide: ACCOUNT_SWITCH_LAUNCHER,
      useExisting: AccountSwitchLauncherAdapter,
    },
    {
      provide: DEVICE_CONFIRMATION_POLICY,
      useValue: options.deviceConfirmation ?? { allowSkip: false },
    },
  ]);
}

/**
 * Loads the `settings` text with a dialog from the Settings feature, so the dialog opens with
 * its heading and names in place: focus lands on the heading as it opens, and a screen reader
 * does not announce text that arrives later. Call it in an injection context.
 */
function withSettingsText(
  loader: ApplicationDialogLoader,
): ApplicationDialogLoader {
  const injector = inject(Injector);
  return () =>
    forkJoin([
      loader(),
      runInInjectionContext(injector, resolveI18nScopes('settings')),
    ]).pipe(map(([component]) => component));
}
