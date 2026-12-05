import type { MatrixSession } from '@trinity/util/matrix';
import { isInstalledNativePlatform } from './mobile-os';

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
  /** Closes the device's machine and deletes its store and its key (Android Keystore, iOS Keychain); nothing there is success. */
  deleteStore(machine: Machine): Promise<void>;
  /**
   * Whether the device's store can never be opened again: its key is gone for good (the
   * Keystore key or Keychain item lost or invalidated, a wrapped key that does not unwrap, or
   * no key file), or the store itself is missing. False when the key is there; null when the
   * key store cannot be reached right now or does not answer in time: a few seconds for the
   * sign-in page, as long as the store's open may take at `start`.
   */
  keyLost(
    machine: Machine,
    wait?: 'sign-in' | 'start',
  ): Promise<boolean | null>;
  /**
   * Deletes the stores of no machine in `keep` that are not open; best-effort. An empty `keep`
   * deletes only with `noSessions`: the caller read a saved, empty session list.
   */
  sweep(keep: readonly Machine[], noSessions: boolean): Promise<void>;
  /**
   * Deletes every native store and their keys, closing every machine first.
   * Resolves `failed` when that failed or did not finish in time; never rejects.
   */
  wipeAll(): Promise<'deleted' | 'failed'>;
}

let connection: Promise<NativeCryptoHost | null> | undefined;

/**
 * The host when crypto runs natively here: in the Android and iOS apps when the build carries
 * the crate's library. Everywhere else (web, Electron, a phone build without the library) it
 * is null and crypto runs on WASM. The plugin and the shim load lazily; one per process. Rejects
 * when the plugin could not be asked; the next call asks again.
 */
export function nativeCryptoHost(): Promise<NativeCryptoHost | null> {
  return (connection ??= isInstalledNativePlatform()
    ? import('./native-crypto-host')
        .then((host) => host.connect())
        .catch((error: unknown) => {
          // A check that failed is asked again by the next caller.
          connection = undefined;
          throw error;
        })
    : Promise.resolve(null));
}

/**
 * {@link NativeCryptoHost.deleteStore} where crypto is native. Resolves `failed` when that
 * failed; never rejects.
 */
export function deleteNativeCryptoStore(
  machine: Machine,
): Promise<'deleted' | 'failed'> {
  return nativeCryptoHost()
    .then((host) => host?.deleteStore(machine))
    .then(
      () => 'deleted' as const,
      () => 'failed' as const,
    );
}
