import { expect, type Page } from '../../fixtures.mts';

/**
 * Wait until the SDK has persisted a sync for this user to its IndexedDB store, so the next
 * load restores it from cache (a returning user) rather than starting cold.
 *
 * The SDK writes that store after its first sync and then at most every five minutes, and
 * the app writes it whenever the page is hidden, which a reload does. A journey that needs
 * a room or space joined after this returns to be missing from the cache a reload replays
 * has to call {@link keepSyncCacheStale} and finish within those five minutes.
 */
export async function waitForPersistedSync(
  page: Page,
  user: string,
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async (localpart) => {
          const dbs = await indexedDB.databases();
          const name = dbs
            .map((d) => d.name ?? '')
            .find((n) => n.includes(`trinity-sync:@${localpart}:`));
          if (!name) return false;
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            if (!db.objectStoreNames.contains('sync')) return false;
            const saved = await new Promise<unknown>((resolve, reject) => {
              const req = db
                .transaction('sync', 'readonly')
                .objectStore('sync')
                .get(['-']); // keyPath ["clobber"]: an array key
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error);
            });
            return !!(saved as { nextBatch?: string } | undefined)?.nextBatch;
          } finally {
            db.close();
          }
        }, user),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/**
 * Hold every `/sync` request the page sends until `release()`, so the app runs on what its
 * sync cache restores. Install it before the navigation it should affect.
 */
export async function holdSync(
  page: Page,
): Promise<{ readonly release: () => void }> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/_matrix/client/**/sync*', async (route) => {
    await gate;
    // A request from before a reload has no page to answer any more.
    await route.continue().catch(() => undefined);
  });
  return { release };
}

/**
 * Keep the app from hearing that the page is hidden, so a reload replays the sync cache as
 * it was last saved, as after a crash or a kill. Lasts until the next navigation.
 */
export async function keepSyncCacheStale(page: Page): Promise<void> {
  await page.evaluate(() =>
    // Capture: at the document, these run before the app's own listener.
    document.addEventListener(
      'visibilitychange',
      (event) => event.stopImmediatePropagation(),
      true,
    ),
  );
}
