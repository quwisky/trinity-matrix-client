import type { EnvironmentProviders } from '@angular/core';
import {
  definePreference,
  providePreferenceDescriptors,
  type PreferenceDescriptor,
  type PreferenceValidation,
  type PreferenceValue,
  type StoredPreference,
} from '@trinity/runtime/preferences';
import { TIMELINE_AVATAR_PRESENCE_PREFERENCE } from './timeline-avatar-presence.preference';

export const CODE_SIZE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'smaller',
    labelKey:
      'settings.preference.conversations.appearance.code-size.option.smaller',
    factor: 0.875,
  }),
  Object.freeze({
    id: 'default',
    labelKey:
      'settings.preference.conversations.appearance.code-size.option.default',
    factor: 1,
  }),
  Object.freeze({
    id: 'larger',
    labelKey:
      'settings.preference.conversations.appearance.code-size.option.larger',
    factor: 1.15,
  }),
] as const);

export type CodeSize = (typeof CODE_SIZE_OPTIONS)[number]['id'];

export const CODE_LINE_PRESENTATION_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'off',
    labelKey:
      'settings.preference.conversations.appearance.code-line-presentation.option.off',
  }),
  Object.freeze({
    id: 'auto',
    labelKey:
      'settings.preference.conversations.appearance.code-line-presentation.option.auto',
  }),
  Object.freeze({
    id: 'always',
    labelKey:
      'settings.preference.conversations.appearance.code-line-presentation.option.always',
  }),
] as const);

export type CodeLinePresentation =
  (typeof CODE_LINE_PRESENTATION_OPTIONS)[number]['id'];

/** `measure` is the `--trinity-measure-prose` value; null keeps the token's default. */
export const MESSAGE_WIDTH_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'standard',
    labelKey:
      'settings.preference.conversations.timeline.message-width.option.standard',
    measure: null,
  }),
  Object.freeze({
    id: 'wide',
    labelKey:
      'settings.preference.conversations.timeline.message-width.option.wide',
    measure: '100ch',
  }),
  Object.freeze({
    id: 'wider',
    labelKey:
      'settings.preference.conversations.timeline.message-width.option.wider',
    measure: '125ch',
  }),
  Object.freeze({
    id: 'full',
    labelKey:
      'settings.preference.conversations.timeline.message-width.option.full',
    measure: '100%',
  }),
] as const);

export type MessageWidth = (typeof MESSAGE_WIDTH_OPTIONS)[number]['id'];

export const CODE_SIZE_PREFERENCE = definePreference({
  id: 'conversations.appearance.code-size',
  owner: 'conversations',
  section: 'appearance',
  order: 50,
  scope: 'installation',
  defaultValue: 'default',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.conversations.appearance.code-size.label',
    descriptionKey:
      'settings.preference.conversations.appearance.code-size.description',
    testId: 'code-size-select',
    options: CODE_SIZE_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.code-size',
    legacyKeys: ['trinity.code-scale'],
    migration: closedStringMigration(isCodeSize),
  },
  validate: closedStringValidation(isCodeSize, 'appearance-code-size-invalid'),
} satisfies PreferenceDescriptor<CodeSize>);

export const CODE_LINE_PRESENTATION_PREFERENCE = definePreference({
  id: 'conversations.appearance.code-line-presentation',
  owner: 'conversations',
  section: 'appearance',
  order: 60,
  scope: 'installation',
  defaultValue: 'auto',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey:
      'settings.preference.conversations.appearance.code-line-presentation.label',
    descriptionKey:
      'settings.preference.conversations.appearance.code-line-presentation.description',
    testId: 'code-lines-select',
    options: CODE_LINE_PRESENTATION_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.appearance.code-line-presentation',
    legacyKeys: ['trinity.code-lines'],
    migration: closedStringMigration(isCodeLinePresentation),
  },
  validate: closedStringValidation(
    isCodeLinePresentation,
    'appearance-code-line-presentation-invalid',
  ),
} satisfies PreferenceDescriptor<CodeLinePresentation>);

export const MESSAGE_WIDTH_PREFERENCE = definePreference({
  id: 'conversations.timeline.message-width',
  owner: 'conversations',
  section: 'timeline',
  order: 20,
  scope: 'installation',
  defaultValue: 'standard',
  sensitivity: 'public',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'select',
    labelKey: 'settings.preference.conversations.timeline.message-width.label',
    descriptionKey:
      'settings.preference.conversations.timeline.message-width.description',
    testId: 'timeline-message-width',
    options: MESSAGE_WIDTH_OPTIONS.map(({ id, labelKey }) => ({
      value: id,
      labelKey,
    })),
  },
  persistence: {
    key: 'trinity.timeline.message-width',
    migration: closedStringMigration(isMessageWidth),
  },
  validate: closedStringValidation(
    isMessageWidth,
    'timeline-message-width-invalid',
  ),
} satisfies PreferenceDescriptor<MessageWidth>);

export const CONVERSATION_APPEARANCE_PREFERENCE_DESCRIPTORS: readonly PreferenceDescriptor<PreferenceValue>[] =
  [
    CODE_SIZE_PREFERENCE,
    CODE_LINE_PRESENTATION_PREFERENCE,
    TIMELINE_AVATAR_PRESENCE_PREFERENCE,
    MESSAGE_WIDTH_PREFERENCE,
  ];

/** Contributes Conversations-owned presentation policy to the preference catalog. */
export function provideConversationAppearancePreferences(): EnvironmentProviders {
  return providePreferenceDescriptors(
    () => CONVERSATION_APPEARANCE_PREFERENCE_DESCRIPTORS,
  );
}

function isCodeSize(value: unknown): value is CodeSize {
  return CODE_SIZE_OPTIONS.some(({ id }) => id === value);
}

function isCodeLinePresentation(value: unknown): value is CodeLinePresentation {
  return CODE_LINE_PRESENTATION_OPTIONS.some(({ id }) => id === value);
}

function isMessageWidth(value: unknown): value is MessageWidth {
  return MESSAGE_WIDTH_OPTIONS.some(({ id }) => id === value);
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
) {
  return {
    currentVersion: 1,
    migrate: (stored: StoredPreference): PreferenceValidation<T> => {
      if (
        (stored.version === 0 || stored.version === 1) &&
        accepts(stored.value)
      ) {
        return { kind: 'accepted', value: stored.value };
      }
      return {
        kind: 'rejected',
        diagnostic: { code: 'appearance-preference-migration-rejected' },
      };
    },
  } as const;
}
