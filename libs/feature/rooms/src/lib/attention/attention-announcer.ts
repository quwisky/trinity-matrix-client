import { effect, inject, signal } from '@angular/core';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
} from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { roomsTranslator } from '../shared/rooms-translator';
import { attentionTitleKey } from './attention-titles';

/**
 * The text for an always-mounted live region: the titles of attention items that were not
 * in the previous list. Items present at the first render are announced once; switching the
 * active account only resets the baseline, since the other account's items are not new.
 * Create it in an injection context.
 */
export class AttentionAnnouncer {
  private readonly status = inject(WORKSPACE_SYSTEM_STATUS);
  private readonly matrix = inject(MatrixClientService);
  private readonly translate = roomsTranslator();
  private known: ReadonlySet<string> | null = null;
  private account: string | null = null;

  readonly message = signal('');

  constructor() {
    effect(() => {
      const items = this.status
        .attention()
        .filter((item) => item.kind !== 'encryption' || !item.forecast);
      const account = this.matrix.activeUserId();
      const text = this.translate();
      // Until the scope loads, keep the baseline so the first items are announced then.
      if (!text('rooms.attention.title')) return;
      const switched = this.known !== null && account !== this.account;
      const fresh = items.filter(
        (item) => !switched && !this.known?.has(identity(item)),
      );
      this.known = new Set(items.map(identity));
      this.account = account;
      if (fresh.length === 0) return;
      this.message.set(
        fresh
          .map((item) =>
            text('rooms.attention.announce', {
              title: text(attentionTitleKey(item)),
            }),
          )
          .join('. '),
      );
    });
  }
}

function identity(item: AttentionItem): string {
  switch (item.kind) {
    case 'encryption':
      return `encryption:${item.prompt}`;
    case 'limited':
      return 'limited';
    case 'sign-in-again':
    case 'sliding-sync-lost':
      return `${item.kind}:${item.accountId}`;
  }
}
