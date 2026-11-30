import { Capacitor, registerPlugin } from '@capacitor/core';
import type { NativeCryptoBridge } from '@trinity/crypto-backend';
import type { NativeCryptoHost } from './native-crypto';

interface Machine {
  readonly userId: string;
  readonly deviceId: string;
}

/**
 * The plugin: libs/native/capacitor-crypto, on Android and iOS.
 */
interface TrinityCryptoPlugin {
  available(): Promise<{ available: boolean }>;
  call(options: Machine & { request: string }): Promise<{ response: string }>;
  callBatch(
    options: Machine & { requests: string },
  ): Promise<{ response: string }>;
  deleteStore(options: Machine): Promise<void>;
  keyStatus(
    options: Machine,
  ): Promise<{ status: 'present' | 'absent' | 'lost' | 'unavailable' }>;
  /** `keep` is a JSON array of `[userId, deviceId]`; an empty one deletes only with `noSessions`. */
  sweep(options: { keep: string; noSessions: boolean }): Promise<void>;
  wipeAll(): Promise<void>;
}

/** How long an erase waits for the native stores to be deleted before it counts as failed. */
const WIPE_BUDGET_MS = 10_000;
/**
 * A key check on the sign-in page that has not answered by then counts as `unavailable`. At start
 * it guards the store's open (`init`), so it waits as long as the open may.
 */
const KEY_STATUS_BUDGET_MS = 5_000;

const plugin = registerPlugin<TrinityCryptoPlugin>('TrinityCrypto');
const key = ({ userId, deviceId }: Machine) =>
  JSON.stringify([userId, deviceId]);

/** The plugin as the shim's bridge: one thread per machine, stores opened natively. */
export const pluginBridge: NativeCryptoBridge = {
  concurrentMachines: true,
  ownsStores: true,
  call: async (request, { userId, deviceId }) =>
    (await plugin.call({ userId, deviceId, request })).response,
  callBatch: async (requests, { userId, deviceId }) =>
    (await plugin.callBatch({ userId, deviceId, requests })).response,
};

/**
 * The host when the plugin is there and its library loaded; null otherwise (WASM). A check that
 * fails rejects: it says nothing about this build, and a WASM answer would refuse its stores.
 */
export async function connect(): Promise<NativeCryptoHost | null> {
  if (!Capacitor.isPluginAvailable('TrinityCrypto')) return null;
  const { available } = await plugin.available();
  if (!available) return null;
  const listeners = new Map<string, () => void>();
  let installed: Promise<void> | undefined;
  return {
    install: () =>
      (installed ??= import('@trinity/crypto-backend')
        .then(async ({ installNativeCrypto }) => {
          await installNativeCrypto({
            bridge: pluginBridge,
            logger: console,
            onMachineLost: (_reason, machine) =>
              listeners.get(key(machine))?.(),
          });
        })
        .catch((error: unknown) => {
          // A chunk that failed to load is tried again by the next start.
          installed = undefined;
          throw error;
        })),
    onMachineLost: (userId, deviceId, listener) => {
      const machine = key({ userId, deviceId });
      listeners.set(machine, listener);
      return () => {
        if (listeners.get(machine) === listener) listeners.delete(machine);
      };
    },
    // The ids only: a caller may pass its whole account record.
    deleteStore: ({ userId, deviceId }) =>
      plugin.deleteStore({ userId, deviceId }),
    keyLost: ({ userId, deviceId }, wait = 'sign-in') =>
      Promise.race([
        plugin
          .keyStatus({ userId, deviceId })
          // No store at all counts too: only a session that already ran natively is asked,
          // so its store went missing (a restore to another phone brings the account list
          // but neither store nor key). An empty store under the old device ID would publish
          // new keys for a device other clients already know.
          .then(
            ({ status }) =>
              status === 'unavailable'
                ? null
                : status === 'lost' || status === 'absent',
            () => null,
          ),
        (wait === 'start'
          ? import('@trinity/crypto-backend').then(
              ({ DEFAULT_SLOW_TIMEOUT_MS }) => DEFAULT_SLOW_TIMEOUT_MS,
            )
          : Promise.resolve(KEY_STATUS_BUDGET_MS)
        ).then(
          (budget) =>
            new Promise<null>((done) => setTimeout(done, budget, null)),
          () => null,
        ),
      ]),
    sweep: (keep, noSessions) =>
      plugin.sweep({
        keep: JSON.stringify(
          keep.map(({ userId, deviceId }) => [userId, deviceId]),
        ),
        noSessions,
      }),
    wipeAll: () =>
      Promise.race([
        plugin.wipeAll().then(
          () => 'deleted' as const,
          () => 'failed' as const,
        ),
        new Promise<'failed'>((done) =>
          setTimeout(done, WIPE_BUDGET_MS, 'failed'),
        ),
      ]),
  };
}
