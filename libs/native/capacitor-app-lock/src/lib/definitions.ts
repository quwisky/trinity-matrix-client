/** The name both hosts register the plugin under: iOS `jsName`, Android `@CapacitorPlugin`. */
export const APP_LOCK_PLUGIN_NAME = 'TrinityAppLock';

/** The native plugin's calls. The PIN is passed once per call and never returned. */
export interface AppLockPlugin {
  pinStatus(): Promise<{ set: boolean; nextAttemptAt: number | null }>;
  setPin(options: { pin: string }): Promise<void>;
  verifyPin(options: { pin: string }): Promise<{
    result: 'verified' | 'failed' | 'delayed' | 'invalid' | 'unavailable';
    nextAttemptAt: number | null;
  }>;
  clearPin(): Promise<void>;
  /** iOS: dismiss what Trinity presented over the web view, but not the photo gallery; Android resolves at once. */
  dismissPresented(): Promise<void>;
  /**
   * While enabled, coming back from the background shows a plain background over the web view
   * until `releaseReturnHold`, so the frame from before a lock is never seen.
   */
  setReturnHold(options: { enabled: boolean }): Promise<void>;
  /** The web view shows what it should. Ignored in the background; the host stops holding by itself after 3 s. */
  releaseReturnHold(): Promise<void>;
}
