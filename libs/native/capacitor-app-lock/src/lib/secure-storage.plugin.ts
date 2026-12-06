import { registerPlugin } from '@capacitor/core';

/** The name both hosts register the plugin under: iOS `jsName`, Android `@CapacitorPlugin`. */
export const SECURE_STORAGE_PLUGIN_NAME = 'TrinitySecureStorage';

/** Named secrets in the iOS Keychain or sealed by an Android Keystore key. */
export interface SecureStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  clear(): Promise<void>;
}

export const secureStoragePlugin = registerPlugin<SecureStoragePlugin>(
  SECURE_STORAGE_PLUGIN_NAME,
);
