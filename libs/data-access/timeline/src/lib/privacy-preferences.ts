import {
  definePreference,
  providePreferenceDescriptors,
  type PreferenceDescriptor,
  type PreferenceValue,
} from '@trinity/runtime/preferences';
import { booleanMigration, validateBoolean } from './boolean-preference';
import { SEARCH_MEMORY_PREFERENCE } from './search-memory.preference';

export const SEND_READ_RECEIPTS_PREFERENCE = definePreference({
  id: 'conversations.privacy.send-read-receipts',
  owner: 'conversations',
  section: 'privacy',
  order: 10,
  scope: 'installation',
  defaultValue: true,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey:
      'settings.preference.conversations.privacy.send-read-receipts.label',
    descriptionKey:
      'settings.preference.conversations.privacy.send-read-receipts.description',
    testId: 'privacy-send-read-receipts',
  },
  persistence: {
    key: 'trinity.privacy.send-read-receipts',
    migration: booleanMigration(),
  },
  validate: validateBoolean,
} satisfies PreferenceDescriptor<boolean>);

export const LINK_PREVIEWS_PREFERENCE = definePreference({
  id: 'conversations.privacy.link-previews',
  owner: 'conversations',
  section: 'privacy',
  order: 20,
  scope: 'installation',
  defaultValue: true,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey: 'settings.preference.conversations.privacy.link-previews.label',
    descriptionKey:
      'settings.preference.conversations.privacy.link-previews.description',
    testId: 'privacy-link-previews',
  },
  persistence: {
    key: 'trinity.privacy.link-previews',
    migration: booleanMigration(),
  },
  validate: validateBoolean,
} satisfies PreferenceDescriptor<boolean>);

export const ENCRYPTED_LINK_PREVIEWS_PREFERENCE = definePreference({
  id: 'conversations.privacy.link-previews-encrypted',
  owner: 'conversations',
  section: 'privacy',
  order: 30,
  scope: 'installation',
  defaultValue: false,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey:
      'settings.preference.conversations.privacy.link-previews-encrypted.label',
    descriptionKey:
      'settings.preference.conversations.privacy.link-previews-encrypted.description',
    testId: 'privacy-link-previews-encrypted',
    nested: true,
    visibleWhen: {
      preferenceId: LINK_PREVIEWS_PREFERENCE.id,
      equals: true,
    },
  },
  persistence: {
    key: 'trinity.privacy.link-previews-encrypted',
    migration: booleanMigration(),
  },
  validate: validateBoolean,
} satisfies PreferenceDescriptor<boolean>);

/**
 * Whether the camera plugin also keeps what the composer captures in the device's photo
 * library. Its own section, so the Privacy page shows it only where the native camera
 * exists: a browser capture input has no gallery to write to.
 */
export const SAVE_CAPTURES_TO_GALLERY_PREFERENCE = definePreference({
  id: 'conversations.privacy.save-captures-to-gallery',
  owner: 'conversations',
  section: 'privacy-capture',
  order: 10,
  scope: 'installation',
  defaultValue: false,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey:
      'settings.preference.conversations.privacy.save-captures-to-gallery.label',
    descriptionKey:
      'settings.preference.conversations.privacy.save-captures-to-gallery.description',
    testId: 'privacy-save-captures-to-gallery',
  },
  persistence: {
    key: 'trinity.privacy.save-captures-to-gallery',
    migration: booleanMigration(),
  },
  validate: validateBoolean,
} satisfies PreferenceDescriptor<boolean>);

/**
 * Whether photos and videos sent as message attachments go out exactly as picked, metadata
 * included, instead of without their location and camera or device details. Profile and
 * room photos are public and stay up, so they are stripped whatever this says.
 */
export const KEEP_PHOTO_METADATA_PREFERENCE = definePreference({
  id: 'conversations.privacy.keep-photo-metadata',
  owner: 'conversations',
  section: 'privacy',
  order: 40,
  scope: 'installation',
  defaultValue: false,
  sensitivity: 'private',
  storage: 'device-preferences',
  export: 'portable',
  editor: {
    kind: 'toggle',
    labelKey:
      'settings.preference.conversations.privacy.keep-photo-metadata.label',
    descriptionKey:
      'settings.preference.conversations.privacy.keep-photo-metadata.description',
    testId: 'privacy-keep-photo-metadata',
  },
  persistence: {
    // Persisted key: renaming it would orphan stored choices.
    key: 'trinity.privacy.keep-photo-metadata',
    migration: booleanMigration(),
  },
  validate: validateBoolean,
} satisfies PreferenceDescriptor<boolean>);

export const PRIVACY_PREFERENCE_DESCRIPTORS: readonly PreferenceDescriptor<PreferenceValue>[] =
  [
    SEND_READ_RECEIPTS_PREFERENCE,
    LINK_PREVIEWS_PREFERENCE,
    ENCRYPTED_LINK_PREVIEWS_PREFERENCE,
    SEARCH_MEMORY_PREFERENCE,
    SAVE_CAPTURES_TO_GALLERY_PREFERENCE,
    KEEP_PHOTO_METADATA_PREFERENCE,
  ];

export const CONVERSATION_PRIVACY_PREFERENCES = {
  sendReadReceipts: SEND_READ_RECEIPTS_PREFERENCE,
  linkPreviews: LINK_PREVIEWS_PREFERENCE,
  linkPreviewsInEncrypted: ENCRYPTED_LINK_PREVIEWS_PREFERENCE,
  saveCapturesToGallery: SAVE_CAPTURES_TO_GALLERY_PREFERENCE,
  keepPhotoMetadata: KEEP_PHOTO_METADATA_PREFERENCE,
  searchMemory: SEARCH_MEMORY_PREFERENCE,
} as const;

/** Contributes Conversations-owned privacy policy to the application catalog. */
export function provideConversationPrivacyPreferences() {
  return providePreferenceDescriptors(() => PRIVACY_PREFERENCE_DESCRIPTORS);
}
