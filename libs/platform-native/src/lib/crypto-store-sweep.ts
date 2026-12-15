import type { PreferencesPlugin } from '@capacitor/preferences';
import type * as matrix from '@trinity/util/matrix';
import type { nativeCryptoHost } from './native-crypto';
import type { SessionStorageService } from './session-storage.service';

/**
 * Delete every `…::matrix-sdk-crypto[-meta]` IndexedDB and every native crypto store not owned
 * by a registered account, then the keys of the swept IndexedDB stores. Loaded lazily from
 * {@link SessionStorageService.sweepOrphanedCryptoStores}, which passes Preferences, itself (its
 * registry read, write queue and store keys, private to everything else), the native host and
 * the store-name helpers: importing those here would split them out of their startup chunks,
 * and each closure passed instead would grow startup. Best-effort; the
 * IndexedDB part is a no-op where `indexedDB.databases()` is unavailable (e.g. Firefox) or
 * off-browser. The native part spares any store whose machine is open (a sign-in in progress).
 */
export async function sweepOrphans(
  preferences: Pick<PreferencesPlugin, 'get'>,
  service: SessionStorageService,
  host: typeof nativeCryptoHost,
  rustCryptoStoreDbNames: typeof matrix.rustCryptoStoreDbNames,
  isRustCryptoStoreDbName: typeof matrix.isRustCryptoStoreDbName,
  syncStoreIndexedDbName: typeof matrix.syncStoreIndexedDbName,
  isSyncStoreDbName: typeof matrix.isSyncStoreDbName,
  slidingSyncSnapshotDbName: typeof matrix.slidingSyncSnapshotDbName,
  isSlidingSyncSnapshotDbName: typeof matrix.isSlidingSyncSnapshotDbName,
): Promise<void> {
  const readRegistry = () => service['readRegistry']();
  const storeKeys = service['storeKeys'];
  // `ACCOUNTS_KEY` (not imported: a value import from the service splits a startup chunk).
  // Android reads an unreadable preferences file as missing values: only a stored list may
  // delete native stores. No list is a fresh install (nothing to sweep) or such a file.
  // Read before the registry, which writes one when it migrates a legacy session.
  const stored = !!(await preferences.get({ key: 'matrix.accounts' })).value;
  const [{ accounts }, native] = await Promise.all([
    readRegistry(),
    host().catch(() => null),
  ]);
  if (stored) {
    await native?.sweep(accounts, accounts.length === 0).catch(() => undefined);
  }
  const idb = globalThis.indexedDB;
  if (typeof idb === 'undefined' || typeof idb.databases !== 'function') {
    return;
  }
  const databases = await idb.databases().catch(() => []);
  // Databases a registered account owns (crypto stores, sync store and sliding-sync snapshot): never delete.
  const owned = new Set<string>();
  const orphanedStores = new Set<string>();
  for (const account of accounts) {
    for (const dbName of rustCryptoStoreDbNames(account.cryptoPrefix)) {
      owned.add(dbName);
    }
    owned.add(syncStoreIndexedDbName(account.userId));
    owned.add(slidingSyncSnapshotDbName(account.userId));
  }
  for (const { name } of databases) {
    // Sync stores are swept too: the factory reset can leave one behind when a second
    // tab holds it open, and the next cold start has no connection to it yet.
    const orphaned =
      !!name &&
      !owned.has(name) &&
      (isRustCryptoStoreDbName(name) ||
        isSyncStoreDbName(name) ||
        isSlidingSyncSnapshotDbName(name));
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
    await service['serialize'](async () => {
      const registry = await readRegistry();
      for (const prefix of orphanedStores) {
        if (!registry.accounts.some((a) => a.cryptoPrefix === prefix)) {
          await storeKeys.remove(prefix).catch(() => undefined);
        }
      }
    });
  }
}
