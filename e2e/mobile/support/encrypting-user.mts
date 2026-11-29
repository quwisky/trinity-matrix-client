import {
  ClientEvent,
  SyncState,
  createClient,
  type MatrixClient,
} from 'matrix-js-sdk/lib/index.js';
import { HOMESERVER_HTTP } from '../../support/homeserver/start.mjs';

const silent = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  getChild: () => silent,
};

/**
 * A device of the token's user with real end-to-end encryption, run by matrix-js-sdk in this
 * process: WASM crypto on a memory store (Node has no IndexedDB), syncing over plain HTTP. It
 * has no cross-signing identity. Resolves after its first sync; stop it with `stopClient()`.
 */
export async function startEncryptingUser(
  accessToken: string,
): Promise<MatrixClient> {
  const { user_id: userId, device_id: deviceId } = await createClient({
    baseUrl: HOMESERVER_HTTP,
    accessToken,
    logger: silent,
  }).whoami();
  const client = createClient({
    baseUrl: HOMESERVER_HTTP,
    accessToken,
    userId,
    deviceId,
    logger: silent,
  });
  try {
    await client.initRustCrypto({ useIndexedDB: false });
    const prepared = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('the first sync did not finish in 30 s')),
        30_000,
      );
      client.on(ClientEvent.Sync, (state) => {
        if (state === SyncState.Prepared) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await client.startClient({ initialSyncLimit: 1, pollTimeout: 1000 });
    await prepared;
  } catch (error) {
    client.stopClient();
    throw error;
  }
  return client;
}
