import type { EnvironmentProviders } from '@angular/core';
import {
  definePreference,
  providePreferenceDescriptors,
  type PreferenceDescriptor,
  type PreferenceValidation,
  type StoredPreference,
} from '@trinity/runtime/preferences';

import { SYSTEM_LANGUAGE } from './locale-resolution';

/** Whether the tag is shipped is decided at resolve time, so removing a language never rejects stored data. */
function validateLanguage(value: unknown): PreferenceValidation<string> {
  if (typeof value === 'string') {
    if (value === SYSTEM_LANGUAGE) {
      return { kind: 'accepted', value };
    }
    try {
      if (Intl.getCanonicalLocales(value).length === 1) {
        return { kind: 'accepted', value };
      }
    } catch {
      // falls through to the rejection below
    }
  }
  return { kind: 'rejected', diagnostic: { code: 'language-invalid' } };
}

export const LANGUAGE_PREFERENCE = definePreference({
  id: 'i18n.language',
  owner: 'i18n',
  section: 'appearance',
  order: 5,
  scope: 'installation',
  defaultValue: SYSTEM_LANGUAGE,
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'excluded',
  editor: { kind: 'none' },
  persistence: {
    key: 'trinity.language',
    migration: {
      currentVersion: 1,
      migrate: (stored: StoredPreference) => validateLanguage(stored.value),
    },
  },
  validate: validateLanguage,
} satisfies PreferenceDescriptor<string>);

export function provideLanguagePreference(): EnvironmentProviders {
  return providePreferenceDescriptors(() => [LANGUAGE_PREFERENCE]);
}
