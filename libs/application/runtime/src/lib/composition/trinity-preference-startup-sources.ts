import { Injectable, inject } from '@angular/core';
import { AppearancePreferences } from '@trinity/application/appearance';
import { GifSettingsService } from '@trinity/data-access/gif';
import { MentionInboxPreferences } from '@trinity/data-access/notifications';
import {
  AccountScopeService,
  RailUnreadChatsPreference,
} from '@trinity/data-access/room-library';
import {
  DateTimeFormatService,
  FeatureFlagsService,
  KeyboardShortcutsService,
  MessageGestureSettingsService,
  PrivacySettingsService,
  ShellLayoutService,
  SystemLineSettingsService,
  type PreferenceInitializationOutcome,
} from '@trinity/platform-native';
import { LANGUAGE_PREFERENCE } from '@trinity/runtime/i18n';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
} from '@trinity/runtime/preferences';
import { Observable, defer, map } from 'rxjs';
import type {
  PreferencePreparationEvidence,
  PreferenceStartupProducer,
  PreferenceStartupSources,
} from './preference-startup.policy';
import { PREFERENCE_STARTUP_PRODUCER_POLICIES } from './preference-startup.policy';

/** Concrete Application composition for every registered preference startup producer. */
@Injectable({ providedIn: 'root' })
export class TrinityPreferenceStartupSources {
  private readonly appearance = inject(AppearancePreferences);
  private readonly shellLayout = inject(ShellLayoutService);
  private readonly featureFlags = inject(FeatureFlagsService);
  private readonly privacy = inject(PrivacySettingsService);
  private readonly systemLines = inject(SystemLineSettingsService);
  private readonly gestures = inject(MessageGestureSettingsService);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly gifs = inject(GifSettingsService);
  private readonly accountScope = inject(AccountScopeService);
  private readonly railUnread = inject(RailUnreadChatsPreference);
  private readonly mentionInbox = inject(MentionInboxPreferences);
  private readonly preferences = inject(PreferenceStoreService);

  sources(): PreferenceStartupSources {
    const initialized = (
      producer: PreferenceStartupProducer,
      operation: () =>
        | Promise<PreferenceInitializationOutcome>
        | Observable<PreferenceInitializationOutcome>,
    ): Observable<PreferencePreparationEvidence> =>
      defer(operation).pipe(
        map((outcome) =>
          outcome.kind === 'ready'
            ? ({ kind: 'ready' } as const)
            : ({
                kind: 'defaulted',
                code:
                  outcome.reason === 'storage-unavailable'
                    ? PREFERENCE_STARTUP_PRODUCER_POLICIES[producer].defaultCode
                    : PREFERENCE_STARTUP_PRODUCER_POLICIES[producer]
                        .invalidCode,
              } as const),
        ),
      );
    return {
      appearance: () =>
        this.appearance.hydrate().pipe(
          map((outcome): PreferencePreparationEvidence =>
            outcome.kind === 'ready'
              ? { kind: 'ready' }
              : {
                  kind: 'defaulted',
                  code: outcome.warning.code,
                  recover: () =>
                    this.appearance.recoverHydration(outcome.failures).pipe(
                      map((recovered): PreferencePreparationEvidence =>
                        recovered.kind === 'ready'
                          ? { kind: 'ready' }
                          : {
                              kind: 'defaulted',
                              code: recovered.warning.code,
                            },
                      ),
                    ),
                },
          ),
        ),
      'shell-layout': () =>
        initialized('shell-layout', () => this.shellLayout.init()),
      'feature-flags': () =>
        initialized('feature-flags', () => this.featureFlags.init()),
      privacy: () =>
        this.privacy.init().pipe(
          map((outcome): PreferencePreparationEvidence =>
            outcome.kind === 'ready'
              ? { kind: 'ready' }
              : {
                  kind: 'defaulted',
                  code: 'privacy-preference-hydration-partial',
                  recover: () =>
                    this.privacy.recoverHydration(outcome.failures).pipe(
                      map((recovered): PreferencePreparationEvidence =>
                        recovered.kind === 'ready'
                          ? { kind: 'ready' }
                          : {
                              kind: 'defaulted',
                              code: 'privacy-preference-hydration-partial',
                            },
                      ),
                    ),
                },
          ),
        ),
      'system-lines': () =>
        initialized('system-lines', () => this.systemLines.init()),
      gestures: () => initialized('gestures', () => this.gestures.init()),
      'date-time': () => initialized('date-time', () => this.dateTime.init()),
      shortcuts: () => initialized('shortcuts', () => this.shortcuts.init()),
      gifs: () => initialized('gifs', () => this.gifs.init()),
      'account-scope': () =>
        this.accountScope.init().pipe(
          map((outcome): PreferencePreparationEvidence =>
            outcome.kind === 'ready'
              ? { kind: 'ready' }
              : {
                  kind: 'defaulted',
                  code: 'account-scope-preference-hydration-partial',
                  recover: () =>
                    this.accountScope.recoverHydration(outcome.failures).pipe(
                      map((recovered): PreferencePreparationEvidence =>
                        recovered.kind === 'ready'
                          ? { kind: 'ready' }
                          : {
                              kind: 'defaulted',
                              code: 'account-scope-preference-hydration-partial',
                            },
                      ),
                    ),
                },
          ),
        ),
      'rail-unread': () =>
        this.railUnread.init().pipe(
          map((outcome): PreferencePreparationEvidence =>
            outcome.kind === 'ready'
              ? { kind: 'ready' }
              : {
                  kind: 'defaulted',
                  code: 'rail-unread-preference-hydration-partial',
                  recover: () =>
                    this.railUnread.recoverHydration(outcome.failures).pipe(
                      map((recovered): PreferencePreparationEvidence =>
                        recovered.kind === 'ready'
                          ? { kind: 'ready' }
                          : {
                              kind: 'defaulted',
                              code: 'rail-unread-preference-hydration-partial',
                            },
                      ),
                    ),
                },
          ),
        ),
      // No `recover`, unlike its neighbours: that writes the default, on, over an "off" it
      // couldn't read. Retry re-reads instead, and Settings is what repairs a corrupt value.
      'mention-inbox': () =>
        this.mentionInbox.init().pipe(
          map((outcome): PreferencePreparationEvidence =>
            outcome.kind === 'ready'
              ? { kind: 'ready' }
              : {
                  kind: 'defaulted',
                  code: 'mention-inbox-preference-hydration-partial',
                },
          ),
        ),
      language: () =>
        this.preferences
          .hydrateDescriptors(INSTALLATION_PREFERENCE_CONTEXT, [
            LANGUAGE_PREFERENCE,
          ])
          .pipe(
            map((outcome): PreferencePreparationEvidence =>
              outcome.kind === 'ready'
                ? { kind: 'ready' }
                : {
                    kind: 'defaulted',
                    code: 'language-preference-hydration-partial',
                  },
            ),
          ),
    };
  }
}
