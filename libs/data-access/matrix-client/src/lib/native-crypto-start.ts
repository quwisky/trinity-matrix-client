import type { nativeCryptoHost } from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import type { MatrixClientStartupError } from './account-start-failure';

/** Plugin and crate codes of a native store that may open on a later try. */
const TEMPORARY_CODES = new Set([
  'StoreUnavailable',
  'StoreBusy',
  'QueueFull',
  'TooManyMachines',
  'UnknownMachine',
]);

/** A running account whose native crypto machine was lost, as its failed restore. */
export interface CryptoLostOutcome {
  readonly accountId: string;
  readonly role: 'active' | 'inactive';
  readonly kind: 'failed';
  readonly failure: 'crypto-failure';
}

/**
 * The crypto step of a stored session's start, loaded lazily so startup holds none of it:
 * it refuses an existing device's store that is missing (`storeGone` says so off a native
 * host) or, on a native host, whose key is gone (`newDevice` creates one). A native host then
 * installs the shim and reacts to a lost machine. Last it opens the store with `open` and
 * resolves whether the host was native. A lost machine stops this
 * start's client; a running account's client is also reported through `lost`, as the
 * failed restore the account runtime publishes (in its role, from `activeUserId`); `onStop`
 * receives the listener's removal before the store opens. `storageKey`'s own rejection is
 * passed on unchanged. `Failure` and `host` are passed in because importing them here would
 * split them out of their startup chunks.
 */
export async function startCrypto(
  Failure: typeof MatrixClientStartupError,
  host: typeof nativeCryptoHost,
  session: MatrixSession,
  newDevice: boolean,
  starting: () => MatrixClient | null,
  clients: ReadonlyMap<string, { readonly client: MatrixClient }>,
  lost: { next(outcome: CryptoLostOutcome): void },
  activeUserId: () => string | null,
  onStop: (stop: () => void) => void,
  storageKey: Promise<Uint8Array | null>,
  storeGone: () => Promise<boolean>,
  open: (storageKey: Uint8Array | null) => Promise<void>,
): Promise<boolean> {
  // The plugin's KeyUnavailable (its Keystore key or a store's wrapped key is gone, or a store
  // exists without one) leaves only a sign-in as a new session, like a lost WASM store key.
  // An outage (a key store that cannot be reached, a store another process holds, a full
  // queue, a call that timed out) is retried: removing the account would delete a sound store.
  const cryptoFailure = (error: unknown) => {
    if (error instanceof Failure) return error;
    const { code, kind, name } = (error ?? {}) as {
      code?: unknown;
      kind?: unknown;
      name?: unknown;
    };
    if (code === 'KeyUnavailable') {
      return new Failure('crypto-store-key-lost', error);
    }
    const temporary =
      TEMPORARY_CODES.has(code as string) ||
      (name === 'NativeBridgeError' && kind === 'timedOut') ||
      name === 'NativeMachineLostError';
    return new Failure(
      temporary ? 'crypto-store-unavailable' : 'crypto-failure',
      error,
    );
  };
  let native: Awaited<ReturnType<typeof nativeCryptoHost>>;
  try {
    native = await host().catch((error: unknown) => {
      throw new Failure('crypto-store-unavailable', error);
    });
    // Opening makes a missing store, so an existing device's store is checked first: an empty
    // store would publish new keys for a device others know.
    if (!newDevice) {
      const lost = native
        ? await native.keyLost(session, 'start')
        : await storeGone().catch(() => null);
      if (lost !== false) {
        throw new Failure(
          lost ? 'crypto-store-key-lost' : 'crypto-store-unavailable',
          new Error(
            lost
              ? 'The crypto store or its key is missing on this device.'
              : 'The crypto store cannot be checked right now.',
          ),
        );
      }
    }
    await native?.install().catch((error: unknown) => {
      throw new Failure('crypto-store-unavailable', error);
    });
    const stop = native?.onMachineLost(session.userId, session.deviceId, () => {
      const client = starting();
      const account = clients.get(session.userId);
      if (!account || account.client !== client) {
        // Still starting: its crypto calls reject, which fails the start.
        client?.stopClient();
        return;
      }
      account.client.stopClient();
      lost.next({
        accountId: session.userId,
        role: activeUserId() === session.userId ? 'active' : 'inactive',
        kind: 'failed',
        failure: 'crypto-failure',
      });
    });
    if (stop) onStop(stop);
  } catch (error) {
    throw cryptoFailure(error);
  }
  const key = await storageKey;
  await open(key).catch((error: unknown) => {
    throw cryptoFailure(error);
  });
  return native !== null;
}
