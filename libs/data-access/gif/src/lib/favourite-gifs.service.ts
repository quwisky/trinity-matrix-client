import { Injectable, computed, inject, signal } from '@angular/core';
import type { Observable } from 'rxjs';
import {
  ClientEvent,
  MatrixError,
  Method,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import { GifSettingsService } from './gif-settings.service';
import {
  gifIdsOf,
  isGifId,
  parseStoredGifs,
  storedGif,
} from './stored-gifs.model';

export const FAVOURITE_GIFS_EVENT_TYPE =
  'dev.trinityproject.trinity.favourite_gifs';

const FAVOURITE_GIFS_KEPT = 100;

interface Change {
  readonly entry: string;
  readonly starred: boolean;
}

interface PendingWrites {
  /** Changes not yet saved, oldest first. */
  changes: readonly Change[];
  /** The last write asked for; the next one starts after it. */
  queue: Promise<void>;
}

/**
 * The Active Account's starred GIFs, newest first, synced through account data. A star shows
 * at once and is taken back if it cannot be saved.
 */
@Injectable({ providedIn: 'root' })
export class FavouriteGifsService {
  private readonly matrix = inject(MatrixClientService);
  private readonly settings = inject(GifSettingsService);
  private readonly base = signal<readonly string[]>([]);
  private readonly unsaved = signal<readonly Change[]>([]);
  private readonly failedAccounts = signal<ReadonlySet<string>>(new Set());
  private readonly writes = new Map<MatrixClient, PendingWrites>();

  private readonly onAccountData = (event: MatrixEvent): void => {
    if (event.getType() === FAVOURITE_GIFS_EVENT_TYPE) {
      this.projection.schedule();
    }
  };

  private readonly projection = projectFromClient({
    id: 'gif.favourites',
    matrix: this.matrix,
    bind: (client) => client.on(ClientEvent.AccountData, this.onAccountData),
    unbind: (client) => client.off(ClientEvent.AccountData, this.onAccountData),
    rebuild: (client) => {
      this.base.set(storedFavourites(client));
      this.unsaved.set(this.writes.get(client)?.changes ?? []);
    },
    reset: () => {
      this.base.set([]);
      this.unsaved.set([]);
    },
  });

  /** The active provider's favourites as bare ids, newest first. */
  readonly ids = computed<ReadonlySet<string>>(
    () =>
      new Set(
        gifIdsOf(
          this.settings.provider(),
          applyChanges(this.base(), this.unsaved()),
        ),
      ),
  );

  /**
   * True when the Active Account's last finished save failed; its next toggle or successful
   * save clears it.
   */
  readonly saveFailed = computed(() =>
    this.failedAccounts().has(this.matrix.activeUserId() ?? ''),
  );

  /** Cold lifetime: keeps the projection attached until the last unsubscribe. */
  run(): Observable<void> {
    return this.projection.run();
  }

  /** Star or unstar a GIF of the active provider for the Active Account. */
  toggle(id: string): void {
    const provider = this.settings.provider();
    // The account whose list is shown, which a switch leaves behind for a moment.
    const client =
      this.projection.client() ??
      (this.matrix.isInitialized ? this.matrix.instance : null);
    if (!client || !isGifId(provider, id)) return;
    const pending = this.writes.get(client) ?? {
      changes: [],
      queue: Promise.resolve(),
    };
    this.writes.set(client, pending);

    const entry = storedGif(provider, id);
    // What is shown, not the SDK cache, which is behind until sync echoes a save.
    const current =
      this.projection.client() === client
        ? applyChanges(this.base(), this.unsaved())
        : applyChanges(storedFavourites(client), pending.changes);
    const change = { entry, starred: !current.includes(entry) };
    pending.changes = [...pending.changes, change];
    this.setSaveFailed(client, false);
    if (this.projection.client() === client) this.unsaved.set(pending.changes);
    pending.queue = pending.queue.then(() =>
      this.save(client, pending, change),
    );
  }

  private async save(
    client: MatrixClient,
    pending: PendingWrites,
    change: Change,
  ): Promise<void> {
    let saved: string[] | null = null;
    try {
      // Account data has no compare-and-set: reading just before only narrows the window in
      // which another device's write is overwritten.
      saved = applyChanges(await serverFavourites(client), [change]);
      await accountData(client).setAccountDataRaw(FAVOURITE_GIFS_EVENT_TYPE, {
        gifs: saved,
      });
      this.setSaveFailed(client, false);
    } catch {
      saved = null;
      this.setSaveFailed(client, true);
    }
    pending.changes = pending.changes.filter((other) => other !== change);
    if (this.projection.client() === client) {
      if (saved) this.base.set(saved);
      this.unsaved.set(pending.changes);
    }
    // Forget a client with nothing left to save, so a signed-out one is not kept alive.
    if (pending.changes.length === 0) this.writes.delete(client);
  }

  private setSaveFailed(client: MatrixClient, failed: boolean): void {
    const userId = client.getUserId() ?? '';
    this.failedAccounts.update((accounts) => {
      const next = new Set(accounts);
      if (failed) next.add(userId);
      else next.delete(userId);
      return next;
    });
  }
}

function applyChanges(
  entries: readonly string[],
  changes: readonly Change[],
): string[] {
  let next = [...entries];
  for (const { entry, starred } of changes) {
    next = next.filter((other) => other !== entry);
    if (starred) next.unshift(entry);
  }
  return next.slice(0, FAVOURITE_GIFS_KEPT);
}

/** The SDK types account data by known event types, and ours is not among them. */
interface AccountDataClient {
  getAccountData(type: string): MatrixEvent | undefined;
  setAccountDataRaw(type: string, content: object): Promise<unknown>;
}

function accountData(client: MatrixClient): AccountDataClient {
  return client as unknown as AccountDataClient;
}

function parseFavourites(content: unknown): string[] {
  const gifs = (content as { gifs?: unknown } | null | undefined)?.gifs;
  return parseStoredGifs(gifs, FAVOURITE_GIFS_KEPT);
}

function storedFavourites(client: MatrixClient): string[] {
  return parseFavourites(
    accountData(client).getAccountData(FAVOURITE_GIFS_EVENT_TYPE)?.getContent(),
  );
}

/** The server's copy, read just before each write so another device's stars are kept. */
async function serverFavourites(client: MatrixClient): Promise<string[]> {
  const userId = client.getUserId();
  if (!userId) throw new Error('favourite GIFs: not signed in');
  try {
    return parseFavourites(
      await client.http.authedRequest<unknown>(
        Method.Get,
        `/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(FAVOURITE_GIFS_EVENT_TYPE)}`,
      ),
    );
  } catch (error) {
    if (error instanceof MatrixError && error.errcode === 'M_NOT_FOUND') {
      return [];
    }
    throw error;
  }
}
