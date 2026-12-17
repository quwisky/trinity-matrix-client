import { Injectable, effect, inject, signal } from '@angular/core';
import {
  WORKSPACE_SYSTEM_STATUS,
  type AttentionItem,
} from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { roomsTranslator } from '../shared/rooms-translator';
import { attentionTitleKey } from './attention-titles';

/**
 * What the announcer last saw, kept for the app session rather than the page, so coming back
 * to the rooms from another page announces only what is new since.
 */
@Injectable({ providedIn: 'root' })
export class AttentionAnnounced {
  known: ReadonlySet<string> | null = null;
  account: string | null = null;
}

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
  private readonly seen = inject(AttentionAnnounced);
  private frame = 0;
  private pending: readonly string[] = [];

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
      const { known } = this.seen;
      const switched = known !== null && account !== this.seen.account;
      const fresh = items.filter(
        (item) => !switched && !known?.has(identity(item)),
      );
      this.seen.known = new Set(items.map(identity));
      this.seen.account = account;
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
