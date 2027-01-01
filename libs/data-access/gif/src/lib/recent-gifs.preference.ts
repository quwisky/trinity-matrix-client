import { Injectable, computed, inject } from '@angular/core';
import {
  INSTALLATION_PREFERENCE_CONTEXT,
  PreferenceStoreService,
  definePreference,
  type PreferenceCommandOutcome,
  type PreferenceDescriptor,
  type PreferenceHydrationOutcome,
  type PreferenceValidation,
  type StoredPreference,
} from '@trinity/runtime/preferences';
import { of, switchMap, type Observable } from 'rxjs';
import { GifSettingsService } from './gif-settings.service';
import { gifIdsOf, parseStoredGifs, storedGif } from './stored-gifs.model';

/** Both providers' picks share this many places. */
const RECENT_GIFS_KEPT = 24;

function validateRecentGifs(
  value: unknown,
): PreferenceValidation<readonly string[]> {
  return Array.isArray(value)
    ? { kind: 'accepted', value: parseStoredGifs(value, RECENT_GIFS_KEPT) }
    : { kind: 'rejected', diagnostic: { code: 'recent-gifs-invalid' } };
}

function migrateRecentGifs(
  stored: StoredPreference,
): PreferenceValidation<readonly string[]> {
  return stored.version === 1
    ? validateRecentGifs(stored.value)
    : {
        kind: 'rejected',
        diagnostic: { code: 'recent-gifs-version-unsupported' },
      };
}

/** The GIFs last sent from this device. Not in the preference catalog: Settings edits nothing. */
export const RECENT_GIFS_PREFERENCE = definePreference({
  id: 'conversations.composer.recent-gifs',
  owner: 'conversations',
  section: 'composer',
  order: 0,
  scope: 'installation',
  defaultValue: [],
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.gif.recent',
    migration: { currentVersion: 1, migrate: migrateRecentGifs },
  },
  validate: validateRecentGifs,
} satisfies PreferenceDescriptor<readonly string[]>);

/** The active provider's recently sent GIFs, newest first. */
@Injectable({ providedIn: 'root' })
export class RecentGifsPreference {
  private readonly preferences = inject(PreferenceStoreService);
  private readonly settings = inject(GifSettingsService);
  private readonly state = this.preferences.stateFor(
    RECENT_GIFS_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  );

  /** Bare provider ids, matching `GifResult.id`. Empty until restored. */
  readonly ids = computed<readonly string[]>(() =>
    gifIdsOf(this.settings.provider(), this.state().value),
  );

  /** Read the stored list. Cold and finite. */
  restore(): Observable<PreferenceHydrationOutcome> {
    return this.preferences.hydrateDescriptors(
      INSTALLATION_PREFERENCE_CONTEXT,
      [RECENT_GIFS_PREFERENCE],
    );
  }

  /**
   * Put a GIF of the active provider first. Cold and finite; writes nothing while the stored
   * list cannot be read.
   */
  record(id: string): Observable<PreferenceCommandOutcome> {
    const entry = storedGif(this.settings.provider(), id);
    // Reads first, so a pick made before `restore` does not overwrite the stored list.
    return this.restore().pipe(
      switchMap((hydration) => {
        const unread =
          hydration.kind === 'partial' &&
          hydration.failures.find(
            (failure) => failure.recovery === 'retry-storage',
          );
        return unread
          ? of<PreferenceCommandOutcome>({
              kind: 'unavailable',
              recovery: unread.recovery,
              diagnostic: unread.diagnostic,
            })
          : this.preferences.setPreference(
              RECENT_GIFS_PREFERENCE,
              INSTALLATION_PREFERENCE_CONTEXT,
              [entry, ...this.state().value],
            );
      }),
    );
  }
}
