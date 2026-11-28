import { Capacitor } from '@capacitor/core';
import type { MatrixSession } from '@trinity/util/matrix';

type Machine = Pick<MatrixSession, 'userId' | 'deviceId'>;

/** Native end-to-end encryption on this host (see `native-crypto-host.ts`). */
export interface NativeCryptoHost {
  /** Puts every crypto start of this process on the native crate; later calls share it. */
  install(): Promise<void>;
  /** Calls `listener` when this device's machine is lost; returns its removal. */
  onMachineLost(
    userId: string,
    deviceId: string,
    listener: () => void,
  ): () => void;
  /** Closes the device's machine and deletes its store and wrapped key; nothing there is success. */
  deleteStore(userId: string, deviceId: string): Promise<void>;
  /** Deletes the stores of no machine in `keep` that are not open; best-effort. */
  sweep(keep: readonly Machine[]): Promise<void>;
  /**
   * Deletes every native store and the Keystore wrapping key, closing every machine first.
   * Resolves `failed` when that failed or did not finish in time; never rejects.
   */
  wipeAll(): Promise<'deleted' | 'failed'>;
}

let connection: Promise<NativeCryptoHost | null> | undefined;

/**
 * The host when crypto runs natively here: on Android when the build carries the crate's
 * library. Everywhere else (web, Electron, iOS for now, an Android build without the library)
 * it is null and crypto runs on WASM. The plugin and the shim load lazily; one per process.
 */
export function nativeCryptoHost(): Promise<NativeCryptoHost | null> {
  return (connection ??=
    Capacitor.getPlatform() === 'android'
      ? import('./native-crypto-host').then((host) => host.connect())
      : Promise.resolve(null));
}

/** {@link NativeCryptoHost.deleteStore} where crypto is native; best-effort, never rejects. */
export function deleteNativeCryptoStore({
  userId,
  deviceId,
}: Machine): Promise<void> {
  return nativeCryptoHost()
    .then((host) => host?.deleteStore(userId, deviceId))
    .catch(() => undefined);
}
