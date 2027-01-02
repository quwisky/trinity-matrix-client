import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
  type Signal,
} from '@angular/core';
import type { Observable } from 'rxjs';
import {
  ClientEvent,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import {
  MatrixClientService,
  projectFromClient,
  syncedAccountData,
  updateAccountData,
} from '@trinity/data-access/matrix-client';
import {
  applyPicks,
  ELEMENT_RECENT_EMOJI_EVENT_TYPE,
  parseElementRecentEmoji,
  parseRecentEmoji,
  RECENT_EMOJI_EVENT_TYPE,
  recentEmojiContent,
  UNSTABLE_RECENT_EMOJI_EVENT_TYPE,
  type RecentEmojiEntry,
} from './recent-emoji.model';

export * from './recent-emoji.model';

/** A burst of picks is written once, this long after the last. */
const WRITE_DELAY_MS = 2_000;

const RECENT_EMOJI_TYPES = new Set([
  RECENT_EMOJI_EVENT_TYPE,
  UNSTABLE_RECENT_EMOJI_EVENT_TYPE,
  ELEMENT_RECENT_EMOJI_EVENT_TYPE,
]);

interface PendingWrites {
  /** Picks not yet saved, oldest first. */
  picks: readonly string[];
  timer: ReturnType<typeof setTimeout> | null;
  /** The write in flight; the next one starts after it. */
  queue: Promise<void>;
}

/**
 * The Active Account's recently used emoji, synced across devices through MSC4356's
 * `m.recent_emoji` account data. A pick shows at once; picks are saved together a moment later.
 */
@Injectable({ providedIn: 'root' })
export class RecentEmojiService {
  private readonly matrix = inject(MatrixClientService);
  private readonly base = signal<readonly RecentEmojiEntry[]>([]);
  private readonly unsaved = signal<readonly string[]>([]);
  private readonly writes = new Map<MatrixClient, PendingWrites>();

  private readonly onAccountData = (event: MatrixEvent): void => {
    if (RECENT_EMOJI_TYPES.has(event.getType())) {
      this.projection.schedule();
    }
  };

  private readonly projection = projectFromClient({
    id: 'media.recent-emoji',
    matrix: this.matrix,
    bind: (client) => client.on(ClientEvent.AccountData, this.onAccountData),
    unbind: (client) => client.off(ClientEvent.AccountData, this.onAccountData),
    rebuild: (client) => {
      this.base.set(storedEntries(client));
      this.unsaved.set(this.writes.get(client)?.picks ?? []);
    },
    reset: () => {
      this.base.set([]);
      this.unsaved.set([]);
    },
  });

  /**
   * As stored, latest first: `mxc://` addresses of custom emoji, and whatever text another app
   * wrote, are for the reader to resolve or leave out.
   */
  readonly recent: Signal<readonly RecentEmojiEntry[]> = computed(() =>
    applyPicks(this.base(), this.unsaved()),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const pending of this.writes.values()) {
        if (pending.timer !== null) clearTimeout(pending.timer);
      }
    });
  }

  /** Cold lifetime: keeps the projection attached until the last unsubscribe. */
  run(): Observable<void> {
    return this.projection.run();
  }

  /**
   * Records a picked emoji for the Active Account. Works with nothing keeping the projection
   * open, as a toolbar's quick reaction does: the save reads the server copy first anyway.
   */
  record(emoji: string): void {
    const client =
      this.projection.client() ??
      (this.matrix.isInitialized ? this.matrix.instance : null);
    if (!client || !emoji) return;
    const pending = this.pendingFor(client);
    pending.picks = [...pending.picks, emoji];
    if (this.projection.client() === client) this.unsaved.set(pending.picks);
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => this.save(client), WRITE_DELAY_MS);
  }

  private pendingFor(client: MatrixClient): PendingWrites {
    let pending = this.writes.get(client);
    if (!pending) {
      pending = { picks: [], timer: null, queue: Promise.resolve() };
      this.writes.set(client, pending);
    }
    return pending;
  }

  private save(client: MatrixClient): void {
    const pending = this.pendingFor(client);
    pending.timer = null;
    const queue = pending.queue.then(async () => {
      const picks = pending.picks;
      if (picks.length === 0) return;
      try {
        const saved = await updateAccountData(
          client,
          RECENT_EMOJI_EVENT_TYPE,
          (stored) => {
            // The local seeds, while the stable type does not exist.
            const entries =
              stored === undefined
                ? storedEntries(client)
                : parseRecentEmoji(stored);
            return recentEmojiContent(applyPicks(entries, picks), stored);
          },
        );
        pending.picks = pending.picks.slice(picks.length);
        if (this.projection.client() === client) {
          this.base.set(parseRecentEmoji(saved));
          this.unsaved.set(pending.picks);
        }
      } catch {
        // Left in `picks`: the next burst saves them.
      }
    });
    pending.queue = queue;
    void queue.then(() => {
      // Forget a client with nothing left to save, so a signed-out one is not kept alive.
      if (
        pending.queue === queue &&
        pending.timer === null &&
        pending.picks.length === 0 &&
        this.writes.get(client) === pending
      ) {
        this.writes.delete(client);
      }
    });
  }
}

/** The local copy: the stable type, else one of the seeds. Only the stable type is written. */
function storedEntries(client: MatrixClient): RecentEmojiEntry[] {
  const stored = (type: string): unknown => syncedAccountData(client, type);
  const stable = stored(RECENT_EMOJI_EVENT_TYPE);
  if (stable !== undefined) return parseRecentEmoji(stable);
  const unstable = stored(UNSTABLE_RECENT_EMOJI_EVENT_TYPE);
  if (unstable !== undefined) return parseRecentEmoji(unstable);
  return parseElementRecentEmoji(stored(ELEMENT_RECENT_EMOJI_EVENT_TYPE));
}
