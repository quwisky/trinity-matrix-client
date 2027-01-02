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
import type { Observable } from 'rxjs';

/** 0 is the default yellow; 1 to 5 run from light to dark. */
const EMOJI_SKIN_TONES = [0, 1, 2, 3, 4, 5] as const;

export type EmojiSkinTone = (typeof EMOJI_SKIN_TONES)[number];

function validateTone(value: unknown): PreferenceValidation<EmojiSkinTone> {
  const tone = EMOJI_SKIN_TONES.find((candidate) => candidate === value);
  return tone === undefined
    ? { kind: 'rejected', diagnostic: { code: 'emoji-skin-tone-invalid' } }
    : { kind: 'accepted', value: tone };
}

function migrateTone(
  stored: StoredPreference,
): PreferenceValidation<EmojiSkinTone> {
  return stored.version === 1
    ? validateTone(stored.value)
    : {
        kind: 'rejected',
        diagnostic: { code: 'emoji-skin-tone-version-unsupported' },
      };
}

/**
 * The skin tone new emoji get on this device. Not in the preference catalog, because the
 * emoji picker edits it and nothing in Settings does.
 */
export const EMOJI_SKIN_TONE_PREFERENCE = definePreference({
  id: 'conversations.composer.emoji-skin-tone',
  owner: 'conversations',
  section: 'composer',
  order: 1,
  scope: 'installation',
  defaultValue: 0,
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.emoji.skin-tone',
    migration: { currentVersion: 1, migrate: migrateTone },
  },
  validate: validateTone,
} satisfies PreferenceDescriptor<EmojiSkinTone>);

/** The emoji skin tone shared by the composer and the reaction picker. */
@Injectable({ providedIn: 'root' })
export class EmojiSkinTonePreference {
  private readonly preferences = inject(PreferenceStoreService);
  private readonly state = this.preferences.stateFor(
    EMOJI_SKIN_TONE_PREFERENCE,
    INSTALLATION_PREFERENCE_CONTEXT,
  );

  /** The default yellow until restored or when nothing valid is stored. */
  readonly tone = computed<EmojiSkinTone>(() => this.state().value);

  /** Read the stored tone. Cold and finite; a failure leaves the tone as it is. */
  restore(): Observable<PreferenceHydrationOutcome> {
    return this.preferences.hydrateDescriptors(
      INSTALLATION_PREFERENCE_CONTEXT,
      [EMOJI_SKIN_TONE_PREFERENCE],
    );
  }

  /** Store the tone for this device. Cold and finite. */
  remember(tone: EmojiSkinTone): Observable<PreferenceCommandOutcome> {
    return this.preferences.setPreference(
      EMOJI_SKIN_TONE_PREFERENCE,
      INSTALLATION_PREFERENCE_CONTEXT,
      tone,
    );
  }
}
