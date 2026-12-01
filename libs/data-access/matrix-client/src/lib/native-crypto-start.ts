import type { nativeCryptoHost } from '@trinity/platform-native';
import type { MatrixSession } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import type { MatrixClientStartupError } from './account-start-failure';

/**
 * Which crypto backend opens a session's store. A new device's store is native whenever the
 * host has native crypto. An existing store opens only on the backend that created it: the
 * other kind is refused, never opened, and the account has to be signed in again on this build.
 * There is no migration between them (the mobile apps have no released users).
 */
export function cryptoBackendFor(input: {
  readonly nativeAvailable: boolean;
  readonly mark: MatrixSession['cryptoBackend'];
  readonly newDevice: boolean;
}): 'native' | 'wasm' | 'refuse' {
  if (input.newDevice) return input.nativeAvailable ? 'native' : 'wasm';
  if ((input.mark === 'native') !== input.nativeAvailable) return 'refuse';
  return input.nativeAvailable ? 'native' : 'wasm';
}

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

/** A session's crypto store was made by the other backend; nothing was opened. */
export class CryptoBackendMismatchError extends Error {
  constructor() {
    super(
      'Encryption was set up by another build: sign out and in again on this build.',
    );
  }
}

/**
 * The crypto step of a stored session's start, loaded lazily so startup holds none of it:
 * picks the backend (refusing a store of the other one), refuses an existing device's native
 * store that is missing or whose key is gone (`newDevice` creates one), installs the shim,
 * reacts to a lost machine, then opens the store with `open`. A lost machine stops this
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
  open: (storageKey: Uint8Array | null) => Promise<void>,
): Promise<void> {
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
  try {
    const native = await host().catch((error: unknown) => {
      throw new Failure('crypto-store-unavailable', error);
    });
    if (
      cryptoBackendFor({
        nativeAvailable: native !== null,
        mark: session.cryptoBackend,
        newDevice: false,
      }) === 'refuse'
    ) {
      throw new Failure(
        'crypto-backend-mismatch',
        new CryptoBackendMismatchError(),
      );
    }
    // The plugin makes a store and key for a missing one, so an existing device's store is
    // checked first: an empty store would publish new keys for a device others know.
    if (native && !newDevice) {
      const lost = await native.keyLost(session, 'start');
      if (lost !== false) {
        throw new Failure(
          lost ? 'crypto-store-key-lost' : 'crypto-store-unavailable',
          new Error(
            lost
              ? 'The native crypto store or its key is missing on this device.'
              : 'The native crypto store cannot be checked right now.',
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
}
