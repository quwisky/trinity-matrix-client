import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
} from '@trinity/application/workspace';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { roomsTranslator } from '../shared/rooms-translator';
import { attentionTitleKey } from './attention-titles';

/**
 * What the announcer last saw, kept for the app session rather than the page, so coming back
 * to the rooms from another page announces only what is new since. Items present at the first
 * render are announced once. Switching to an account restored at the start only resets the
 * baseline, since its items are not new; one signed in since, or signed out and in again, has
 * its items announced.
 */
@Injectable({ providedIn: 'root' })
export class AttentionAnnounced {
  private readonly matrix = inject(MatrixClientService);
  private readonly accountRuntime = inject(AccountRuntimeService);
  /** The items last seen, by identity, with the account each is about (null: about no account). */
  private known: ReadonlyMap<string, string | null> | null = null;
  private account: string | null = null;
  /** Accounts whose items were already there for the reader: switching to one announces nothing. */
  private readonly familiar = new Set<string>();

  constructor() {
    // A root effect, so a sign-out is seen while the rooms page is closed too.
    effect(() => {
      // A restarting account is off the list only until its new start.
      const signedIn = new Set([
        ...this.matrix.accountIds(),
        ...this.matrix.restarting(),
      ]);
      if (this.known === null || this.accountRuntime.restoringInBackground()) {
        for (const account of signedIn) this.familiar.add(account);
      }
      for (const account of this.familiar) {
        if (!signedIn.has(account)) this.familiar.delete(account);
      }
      if (this.known) {
        this.known = new Map(
          [...this.known].filter(
            ([, about]) => about === null || signedIn.has(about),
          ),
        );
      }
    });
  }

  /** Note the items now shown for `account` and return those to announce. */
  remember(
    items: readonly AttentionItem[],
    account: string | null,
  ): AttentionItem[] {
    const known = this.known;
    if (known === null) {
      for (const id of untracked(this.matrix.accountIds)) this.familiar.add(id);
    }
    const quiet =
      known !== null &&
      account !== this.account &&
      account !== null &&
      this.familiar.has(account);
    const fresh = quiet
      ? []
      : items.filter((item) => !known?.has(identity(item, account)));
    this.known = new Map(
      items.map((item) => [identity(item, account), about(item, account)]),
    );
    this.account = account;
    if (account !== null) this.familiar.add(account);
    return fresh;
  }
}

/**
 * The text for an always-mounted live region: the titles of attention items that were not
 * in the previous list ({@link AttentionAnnounced}). Create it in an injection context.
 */
export class AttentionAnnouncer {
  private readonly status = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly matrix = inject(MatrixClientService);
  private readonly translate = roomsTranslator();
  private readonly seen = inject(AttentionAnnounced);
  private frame = 0;
  private pending: readonly string[] = [];

  readonly message = signal('');

  constructor() {
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.frame));
    effect(() => {
      const items = this.status
        .attention()
        .filter((item) => item.kind !== 'encryption' || !item.forecast);
      const account = this.matrix.activeUserId();
      const text = this.translate();
      // Until the scope loads, keep the baseline so the first items are announced then.
      if (!text('rooms.attention.title')) return;
      const fresh = this.seen.remember(items, account);
      if (fresh.length === 0) return;
      const message = [
        ...this.pending,
        ...fresh.map((item) =>
          text('rooms.attention.announce', {
            title: text(attentionTitleKey(item)),
          }),
        ),
      ];
      // Writing the same text again changes nothing a screen reader hears, so the region is
      // emptied first and the text written on the next frame.
      this.pending = message;
      this.message.set('');
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => {
        this.pending = [];
        this.message.set(message.join('. '));
      });
    });
  }
}

/** The account an item is about: the encryption prompt is the active account's. */
function about(item: AttentionItem, active: string | null): string | null {
  switch (item.kind) {
    case 'encryption':
      return active;
    case 'limited':
      return null;
    case 'sign-in-again':
    case 'sliding-sync-lost':
    case 'account-suspended':
      return item.accountId;
  }
}

function identity(item: AttentionItem, active: string | null): string {
  switch (item.kind) {
    case 'encryption':
      return `encryption:${active}:${item.prompt}`;
    case 'limited':
      return 'limited';
    case 'sign-in-again':
    case 'sliding-sync-lost':
    case 'account-suspended':
      return `${item.kind}:${item.accountId}`;
  }
}
