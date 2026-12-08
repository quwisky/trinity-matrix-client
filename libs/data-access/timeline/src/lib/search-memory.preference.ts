import {
  definePreference,
  type PreferenceDescriptor,
  type PreferenceValidation,
  type StoredPreference,
} from '@trinity/runtime/preferences';

/** How long the text read by a search of older encrypted messages stays in memory. */
export const SEARCH_MEMORY_MODES = [
  {
    id: 'room-open',
    labelKey:
      'settings.preference.conversations.privacy.search-memory.option.room-open',
  },
  {
    id: 'session',
    labelKey:
      'settings.preference.conversations.privacy.search-memory.option.session',
  },
] as const;

export type SearchMemoryMode = (typeof SEARCH_MEMORY_MODES)[number]['id'];

const isMode = (value: unknown): value is SearchMemoryMode =>
  SEARCH_MEMORY_MODES.some(({ id }) => id === value);

function validateMode(value: unknown): PreferenceValidation<SearchMemoryMode> {
  return isMode(value)
    ? { kind: 'accepted', value }
    : { kind: 'rejected', diagnostic: { code: 'search-memory-invalid' } };
}

export const SEARCH_MEMORY_PREFERENCE = definePreference({
  id: 'conversations.privacy.search-memory',
  owner: 'conversations',
  section: 'privacy',
  order: 35,
  scope: 'installation',
  defaultValue: 'room-open',
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'excluded',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.conversations.privacy.search-memory.label',
    descriptionKey:
      'settings.preference.conversations.privacy.search-memory.description',
    testId: 'privacy-search-memory',
    options: SEARCH_MEMORY_MODES.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.privacy.search-memory',
    migration: {
      currentVersion: 1,
      migrate: (stored: StoredPreference) => validateMode(stored.value),
    },
  },
  validate: validateMode,
} satisfies PreferenceDescriptor<SearchMemoryMode>);
