import type * as matrix from '@trinity/util/matrix';
import type { CryptoStoreKeyService } from './crypto-store-key.service';
import type { nativeCryptoHost } from './native-crypto';
import type { AccountRecord } from './session-storage.service';

/**
 * Delete every `…::matrix-sdk-crypto[-meta]` IndexedDB and every native crypto store not owned
 * by a registered account, then the keys of the swept IndexedDB stores. Loaded lazily from
 * {@link SessionStorageService.sweepOrphanedCryptoStores}, which passes its registry read, its
 * write queue, the native host and the store-name helpers: importing those here would split
 * them out of their startup chunks. Best-effort; the
 * IndexedDB part is a no-op where `indexedDB.databases()` is unavailable (e.g. Firefox) or
 * off-browser. The native part spares any store whose machine is open (a sign-in in progress).
 */
export async function sweepOrphans(
  readRegistry: () => Promise<{
    readonly accounts: readonly AccountRecord[];
  } | null>,
  serialize: (write: () => Promise<void>) => Promise<void>,
  storeKeys: CryptoStoreKeyService,
  host: typeof nativeCryptoHost,
  rustCryptoStoreDbNames: typeof matrix.rustCryptoStoreDbNames,
  isRustCryptoStoreDbName: typeof matrix.isRustCryptoStoreDbName,
  syncStoreIndexedDbName: typeof matrix.syncStoreIndexedDbName,
  isSyncStoreDbName: typeof matrix.isSyncStoreDbName,
): Promise<void> {
  const [registry, native] = await Promise.all([
    readRegistry(),
    host().catch(() => null),
  ]);
  const accounts = registry?.accounts ?? [];
  // Only a stored list may delete native stores: no list is a fresh install or an unreadable
  // file, and a fresh install has nothing to sweep.
  if (registry) {
    await native?.sweep(accounts, accounts.length === 0).catch(() => undefined);
  }
  const idb = globalThis.indexedDB;
  if (typeof idb === 'undefined' || typeof idb.databases !== 'function') {
    return;
  }
  const databases = await idb.databases().catch(() => []);
  // Databases a registered account owns (crypto stores and sync store): never delete.
  const owned = new Set<string>();
  const orphanedStores = new Set<string>();
  for (const account of accounts) {
    for (const dbName of rustCryptoStoreDbNames(account.cryptoPrefix)) {
      owned.add(dbName);
    }
    owned.add(syncStoreIndexedDbName(account.userId));
  }
  for (const { name } of databases) {
    // Sync stores are swept too: the factory reset can leave one behind when a second
    // tab holds it open, and the next cold start has no connection to it yet.
    const orphaned =
      !!name &&
      !owned.has(name) &&
      (isRustCryptoStoreDbName(name) || isSyncStoreDbName(name));
    if (orphaned) {
      try {
        idb.deleteDatabase(name);
      } catch {
        // Best-effort: leave what we can't delete for a later run.
      }
      if (isRustCryptoStoreDbName(name)) {
        orphanedStores.add(name.slice(0, name.lastIndexOf('::')));
      }
    }
  }
  if (orphanedStores.size > 0) {
    // Serialized and re-reading the registry, so a sign-in that binds one of these prefixes
    // meanwhile keeps the key it just created.
    await serialize(async () => {
      const current = (await readRegistry())?.accounts ?? [];
      for (const prefix of orphanedStores) {
        if (!current.some((a) => a.cryptoPrefix === prefix)) {
          await storeKeys.remove(prefix).catch(() => undefined);
        }
      }
    });
  }
}
