import type { EnvironmentProviders } from '@angular/core';
import {
  definePreference,
  providePreferenceDescriptors,
  type PreferenceDescriptor,
  type PreferenceValidation,
  type PreferenceValue,
  type StoredPreference,
} from '@trinity/runtime/preferences';
import {
  THEME_CATALOG,
  type ThemeId,
  type ThemeMode,
} from '@trinity/theme-foundation';

export const TEXT_SIZE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'small',
    labelKey:
      'settings.preference.design-system.appearance.text-size.option.small',
    percent: 87.5,
  }),
  Object.freeze({
    id: 'default',
    labelKey:
      'settings.preference.design-system.appearance.text-size.option.default',
    percent: 100,
  }),
  Object.freeze({
    id: 'large',
    labelKey:
      'settings.preference.design-system.appearance.text-size.option.large',
    percent: 112.5,
  }),
  Object.freeze({
    id: 'larger',
    labelKey:
      'settings.preference.design-system.appearance.text-size.option.larger',
    percent: 125,
  }),
] as const);

export type TextSize = (typeof TEXT_SIZE_OPTIONS)[number]['id'];

const DENSITY_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'cosy',
    labelKey:
      'settings.preference.design-system.appearance.density.option.cosy',
  }),
  Object.freeze({
    id: 'compact',
    labelKey:
      'settings.preference.design-system.appearance.density.option.compact',
  }),
  Object.freeze({
    id: 'spacious',
    labelKey:
      'settings.preference.design-system.appearance.density.option.spacious',
  }),
] as const);

export type AppearanceDensity = (typeof DENSITY_OPTIONS)[number]['id'];

const ROOM_LIST_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'rich',
    labelKey:
      'settings.preference.design-system.appearance.room-list.option.rich',
  }),
  Object.freeze({
    id: 'compact',
    labelKey:
      'settings.preference.design-system.appearance.room-list.option.compact',
  }),
] as const);

export type AppearanceRoomList = (typeof ROOM_LIST_OPTIONS)[number]['id'];

export const MODE_PREFERENCE = definePreference({
  id: 'design-system.appearance.mode',
  owner: 'design-system',
  section: 'appearance',
  order: 10,
  scope: 'installation',
  defaultValue: THEME_CATALOG.defaults.mode,
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.design-system.appearance.mode.label',
    descriptionKey:
      'settings.preference.design-system.appearance.mode.description',
    testId: 'theme-mode-select',
    options: THEME_CATALOG.modes.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.mode',
    legacyKeys: ['trinity.theme'],
    migration: closedStringMigration(isThemeMode),
  },
  validate: closedStringValidation(isThemeMode, 'appearance-mode-invalid'),
} satisfies PreferenceDescriptor<ThemeMode>);

/** Retired theme ids and the Theme they became. */
export const THEME_RENAMES: Readonly<Record<string, string>> = {
  onyx: 'trinity',
  classic: 'trinity',
  midnight: 'trinity',
};

/** Retired dark themes whose users keep their darkness through true black. */
const TRUE_BLACK_THEMES: ReadonlySet<unknown> = new Set(['onyx', 'midnight']);

export const THEME_PREFERENCE = definePreference({
  id: 'design-system.appearance.theme',
  owner: 'design-system',
  section: 'appearance',
  order: 20,
  scope: 'installation',
  defaultValue: THEME_CATALOG.defaults.theme,
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.design-system.appearance.theme.label',
    descriptionKey:
      'settings.preference.design-system.appearance.theme.description',
    testId: 'theme-select',
    options: THEME_CATALOG.themes.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.theme',
    legacyKeys: ['trinity.palette'],
    migration: closedStringMigration(isThemeId, 3, THEME_RENAMES),
  },
  validate: closedStringValidation(isThemeId, 'appearance-theme-invalid'),
} satisfies PreferenceDescriptor<ThemeId>);

export const TEXT_SIZE_PREFERENCE = definePreference({
  id: 'design-system.appearance.text-size',
  owner: 'design-system',
  section: 'appearance',
  order: 30,
  scope: 'installation',
  defaultValue: 'default',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.design-system.appearance.text-size.label',
    descriptionKey:
      'settings.preference.design-system.appearance.text-size.description',
    testId: 'text-scale-select',
    options: TEXT_SIZE_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.text-size',
    legacyKeys: ['trinity.text-scale'],
    migration: closedStringMigration(isTextSize),
  },
  validate: closedStringValidation(isTextSize, 'appearance-text-size-invalid'),
} satisfies PreferenceDescriptor<TextSize>);

export const DENSITY_PREFERENCE = definePreference({
  id: 'design-system.appearance.density',
  owner: 'design-system',
  section: 'appearance',
  order: 40,
  scope: 'installation',
  defaultValue: 'cosy',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.design-system.appearance.density.label',
    descriptionKey:
      'settings.preference.design-system.appearance.density.description',
    testId: 'density-select',
    options: DENSITY_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.density',
    legacyKeys: ['trinity.density'],
    migration: closedStringMigration(isAppearanceDensity),
  },
  validate: closedStringValidation(
    isAppearanceDensity,
    'appearance-density-invalid',
  ),
} satisfies PreferenceDescriptor<AppearanceDensity>);

export const ROOM_LIST_PREFERENCE = definePreference({
  id: 'design-system.appearance.room-list',
  owner: 'design-system',
  section: 'appearance',
  order: 50,
  scope: 'installation',
  defaultValue: 'rich',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.design-system.appearance.room-list.label',
    descriptionKey:
      'settings.preference.design-system.appearance.room-list.description',
    testId: 'room-list-select',
    options: ROOM_LIST_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.room-list',
    migration: closedStringMigration(isAppearanceRoomList),
  },
  validate: closedStringValidation(
    isAppearanceRoomList,
    'appearance-room-list-invalid',
  ),
} satisfies PreferenceDescriptor<AppearanceRoomList>);

/** Pure black grounds whenever dark Mode is in effect; light Mode ignores it. */
export const TRUE_BLACK_PREFERENCE = definePreference({
  id: 'design-system.appearance.true-black',
  owner: 'design-system',
  section: 'appearance',
  order: 60,
  scope: 'installation',
  defaultValue: false,
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey: 'settings.preference.design-system.appearance.true-black.label',
    descriptionKey:
      'settings.preference.design-system.appearance.true-black.description',
    testId: 'true-black',
  },
  persistence: {
    key: 'trinity.appearance.true-black',
    // A saved Theme stands in for a missing choice: a retired dark Theme means true black.
    legacyKeys: ['trinity.appearance.theme', 'trinity.palette'],
    migration: {
      currentVersion: 1,
      migrate: (stored: StoredPreference): PreferenceValidation<boolean> =>
        isSavedThemeId(stored.value)
          ? { kind: 'accepted', value: TRUE_BLACK_THEMES.has(stored.value) }
          : stored.version <= 1 && typeof stored.value === 'boolean'
            ? { kind: 'accepted', value: stored.value }
            : {
                kind: 'rejected',
                diagnostic: {
                  code: 'appearance-preference-migration-rejected',
                },
              },
    },
  },
  validate: (value: unknown): PreferenceValidation<boolean> =>
    typeof value === 'boolean'
      ? { kind: 'accepted', value }
      : {
          kind: 'rejected',
          diagnostic: { code: 'appearance-true-black-invalid' },
        },
} satisfies PreferenceDescriptor<boolean>);

export const DESIGN_SYSTEM_APPEARANCE_PREFERENCE_DESCRIPTORS: readonly PreferenceDescriptor<PreferenceValue>[] =
  [
    MODE_PREFERENCE,
    // Hydrates first: it reads the saved Theme before Theme's migration rewrites it.
    TRUE_BLACK_PREFERENCE,
    THEME_PREFERENCE,
    TEXT_SIZE_PREFERENCE,
    DENSITY_PREFERENCE,
    ROOM_LIST_PREFERENCE,
  ];

export function provideDesignSystemAppearancePreferences(): EnvironmentProviders {
  return providePreferenceDescriptors(
    () => DESIGN_SYSTEM_APPEARANCE_PREFERENCE_DESCRIPTORS,
  );
}

function isThemeMode(value: unknown): value is ThemeMode {
  return THEME_CATALOG.modes.some(({ id }) => id === value);
}

function isThemeId(value: unknown): value is ThemeId {
  return THEME_CATALOG.themes.some(({ id }) => id === value);
}

/** A Theme id as storage may hold it: current, or retired and renamed. */
function isSavedThemeId(value: unknown): value is string {
  return (
    isThemeId(value) ||
    (typeof value === 'string' && Object.hasOwn(THEME_RENAMES, value))
  );
}

function isTextSize(value: unknown): value is TextSize {
  return TEXT_SIZE_OPTIONS.some(({ id }) => id === value);
}

function isAppearanceDensity(value: unknown): value is AppearanceDensity {
  return DENSITY_OPTIONS.some(({ id }) => id === value);
}

function isAppearanceRoomList(value: unknown): value is AppearanceRoomList {
  return ROOM_LIST_OPTIONS.some(({ id }) => id === value);
}

function closedStringValidation<T extends string>(
  accepts: (value: unknown) => value is T,
  diagnosticCode: string,
): (value: unknown) => PreferenceValidation<T> {
  return (value) =>
    accepts(value)
      ? { kind: 'accepted', value }
      : { kind: 'rejected', diagnostic: { code: diagnosticCode } };
}

function closedStringMigration<T extends string>(
  accepts: (value: unknown) => value is T,
  currentVersion = 1,
  /** Retired values and the value that replaces each, applied before validation. */
  renames: Readonly<Record<string, string>> = {},
) {
  return {
    currentVersion,
    migrate: (stored: StoredPreference): PreferenceValidation<T> => {
      const value =
        typeof stored.value === 'string'
          ? Object.hasOwn(renames, stored.value)
            ? renames[stored.value]
            : stored.value
          : stored.value;
      if (stored.version <= currentVersion && accepts(value)) {
        return { kind: 'accepted', value };
      }
      return {
        kind: 'rejected',
        diagnostic: { code: 'appearance-preference-migration-rejected' },
      };
    },
  } as const;
}
