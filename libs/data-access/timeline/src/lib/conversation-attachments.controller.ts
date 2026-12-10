import { Injectable, inject, signal } from '@angular/core';
import { Direction, Filter, type MatrixClient } from 'matrix-js-sdk';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import { isRoomEncrypted } from '@trinity/util/matrix';
import type { ConversationKey } from './conversation-messages';
import { projectMessage } from './project-message';

/** Kept out of the first bundle, as for search and message context. */
const loadHistoryPages = () => import('./history-pages');

/** Attachments one {@link ConversationAttachmentsController.loadMore} tries to add. */
const WANTED = 30;
/** Pages one `loadMore` reads at most: an encrypted room with few attachments stops here. */
const PAGE_CAP = 5;

const ATTACHMENT_KINDS: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'file',
]);

/** One attachment of a room's history, newest first in {@link ConversationAttachments.items}. */
export interface AttachmentItem {
  readonly eventId: string;
  readonly senderName: string;
  readonly ts: number;
  readonly media: PresentedMediaReference;
  /** The thread the message is in; null for one in the room's main timeline. */
  readonly threadRootId: string | null;
}

/** `more`: the last read stopped before the room's start. */
export type AttachmentsState = 'idle' | 'loading' | 'more' | 'done' | 'failed';

/**
 * One Conversation's images, videos and files, read from its history a page at a time
 * without adding anything to the room. The homeserver filters an unencrypted room
 * (`contains_url`); an encrypted room's pages are decrypted and filtered here.
 */
@Injectable()
export class ConversationAttachmentsController {
  private readonly pipeline = inject(MediaPipeline);
  private readonly itemsSignal = signal<readonly AttachmentItem[]>([]);
  private readonly stateSignal = signal<AttachmentsState>('idle');
  private readonly unreadableSignal = signal(0);
  private key: ConversationKey | null = null;
  private client: MatrixClient | null = null;
  /** Where the next read starts; null reads from the newest event. */
  private token: string | null = null;
  /** Bumped by restart and release, so a superseded read lands nowhere. */
  private run = 0;

  readonly items = this.itemsSignal.asReadonly();
  readonly state = this.stateSignal.asReadonly();
  /** Messages read that could not be decrypted, so may hide an attachment. */
  readonly unreadable = this.unreadableSignal.asReadonly();

  attach(key: ConversationKey, client: MatrixClient): void {
    if (
      this.client === client &&
      this.key?.accountId === key.accountId &&
      this.key.roomId === key.roomId
    ) {
      return;
    }
    this.release();
    this.key = key;
    this.client = client;
  }

  release(): void {
    this.key = null;
    this.client = null;
    this.reset();
  }

  /** Forget what was read and read the newest attachments again. */
  restart(): void {
    this.reset();
    this.loadMore();
  }

  loadMore(): void {
    const { client, key } = this;
    const state = this.stateSignal();
    if (!client || !key || state === 'loading' || state === 'done') return;
    const run = this.run;
    this.stateSignal.set('loading');
    this.read(client, key.roomId, run).then(
      (next) => {
        if (run === this.run) this.stateSignal.set(next);
      },
      () => {
        if (run === this.run) this.stateSignal.set('failed');
      },
    );
  }

  private reset(): void {
    this.run++;
    this.token = null;
    this.itemsSignal.set([]);
    this.unreadableSignal.set(0);
    this.stateSignal.set('idle');
  }

  private async read(
    client: MatrixClient,
    roomId: string,
    run: number,
  ): Promise<'more' | 'done'> {
    const room = client.getRoom(roomId);
    if (!room) return 'done';
    const [{ editTarget, fetchHistoryEvents, isReaction }, encrypted] =
      await Promise.all([
        loadHistoryPages(),
        isRoomEncrypted(room, client.getCrypto?.()),
      ]);
    // The server cannot see inside an encrypted event, so there it filters nothing.
    const filter = encrypted
      ? undefined
      : Filter.fromJson(client.getUserId(), 'attachments', {
          room: { timeline: { contains_url: true } },
        });
    let found = 0;
    for (let page = 0; page < PAGE_CAP && found < WANTED; page++) {
      const { events, nextToken } = await fetchHistoryEvents(
        client,
        roomId,
        this.token,
        Direction.Backward,
        undefined,
        filter,
      );
      if (run !== this.run) return 'done';
      const items: AttachmentItem[] = [];
      let unreadable = 0;
      for (const event of events) {
        if (event.isDecryptionFailure()) {
          if (!isReaction(event)) unreadable++;
          continue;
        }
        if (event.isRedacted() || editTarget(event)) continue;
        const view = projectMessage(
          client,
          room,
          event,
          null,
          encrypted,
          this.pipeline,
        );
        // A voice message is a message spoken, not a file shared.
        if (
          !view?.media ||
          view.media.isVoice ||
          !ATTACHMENT_KINDS.has(view.kind)
        ) {
          continue;
        }
        const root = event.threadRootId;
        items.push({
          eventId: view.id,
          senderName: view.senderName,
          ts: view.timestamp,
          media: view.media,
          threadRootId: root && root !== view.id ? root : null,
        });
      }
      found += items.length;
      this.token = nextToken;
      if (items.length > 0) {
        this.itemsSignal.update((held) => [...held, ...items]);
      }
      if (unreadable > 0) this.unreadableSignal.update((n) => n + unreadable);
      if (!nextToken) return 'done';
    }
    return 'more';
  }
}
