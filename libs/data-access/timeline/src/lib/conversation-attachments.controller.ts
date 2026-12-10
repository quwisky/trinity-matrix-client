import { Injectable, inject, signal } from '@angular/core';
import {
  Direction,
  Filter,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import {
  MediaPipeline,
  type PresentedMediaReference,
} from '@trinity/data-access/media';
import {
  displayContent,
  isRoomEncrypted,
  validReplacement,
} from '@trinity/util/matrix';
import type { ConversationKey } from './conversation-messages';
import type { MessageShield } from './message-presentation';
import { projectMessage } from './project-message';
import {
  resolveShieldsInto,
  resolvedShields,
  shieldsToCheck,
  shownShield,
  shownSubject,
  unencryptedShieldFor,
} from './shields';

/** Kept out of the first bundle, as for search and message context. */
const loadHistoryPages = () => import('./history-pages');

/** Attachments one {@link ConversationAttachmentsController.loadMore} tries to add. */
const WANTED = 30;
/** Pages one `loadMore` reads at most: an encrypted room with few attachments stops here. */
const PAGE_CAP = 5;
/** How long one page may take before the read fails. */
const PAGE_TIMEOUT_MS = 30_000;

/** Rejects once `work` has taken {@link PAGE_TIMEOUT_MS}; its late result is dropped. */
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Timed out reading history')),
          PAGE_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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
  /** The shield the message's timeline row shows: not encrypted, or of doubtful authenticity. */
  readonly shield: MessageShield | null;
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
  /** Bumped by reset, so a superseded read lands nowhere. */
  private run = 0;
  /** The room's newest event when the held items began to be read. */
  private head: string | null = null;
  /** Edits read before the messages they replace, which are older; see `keepNewer`. */
  private readonly edits = new Map<string, MatrixEvent>();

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

  /**
   * The panel opened: read the newest attachments, unless what is held is still current.
   * Kept across a close, so going to a message and back does not lose the place.
   */
  open(): void {
    if (this.stateSignal() !== 'idle' && this.head !== this.newestEventId()) {
      this.reset();
    }
    if (this.stateSignal() === 'idle') this.loadMore();
  }

  loadMore(): void {
    const { client, key } = this;
    const state = this.stateSignal();
    if (!client || !key || state === 'loading' || state === 'done') return;
    const run = this.run;
    if (this.token === null) this.head = this.newestEventId();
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

  private newestEventId(): string | null {
    const room = this.key && this.client?.getRoom(this.key.roomId);
    return room?.getLiveTimeline().getEvents().at(-1)?.getId() ?? null;
  }

  private reset(): void {
    this.run++;
    this.token = null;
    this.edits.clear();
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
    // Not an empty room: fail, so the panel offers to try again once the room has arrived.
    if (!room) throw new Error('Room not loaded');
    const crypto = client.getCrypto?.();
    const [
      {
        decryptBundledEdits,
        editTarget,
        fetchHistoryEvents,
        isReaction,
        keepNewer,
      },
      encrypted,
    ] = await Promise.all([loadHistoryPages(), isRoomEncrypted(room, crypto)]);
    if (run !== this.run) return 'done';
    const shieldFor = unencryptedShieldFor(room, encrypted);
    // The server cannot see inside an encrypted event, so there it filters nothing.
    const filter = encrypted
      ? undefined
      : Filter.fromJson(client.getUserId(), 'attachments', {
          room: { timeline: { contains_url: true } },
        });
    let found = 0;
    for (let page = 0; page < PAGE_CAP && found < WANTED; page++) {
      const { events, nextToken } = await bounded(
        fetchHistoryEvents(
          client,
          roomId,
          this.token,
          Direction.Backward,
          undefined,
          filter,
        ),
      );
      await decryptBundledEdits(client, events);
      if (run !== this.run) return 'done';
      const messages: MatrixEvent[] = [];
      let unreadable = 0;
      for (const event of events) {
        if (event.isDecryptionFailure()) {
          if (!isReaction(event)) unreadable++;
        } else if (editTarget(event)) {
          keepNewer(this.edits, event);
        } else if (!event.isRedacted()) {
          messages.push(event);
        }
      }
      for (const event of messages) {
        const id = event.getId() ?? '';
        const edit = this.edits.get(id);
        // A valid bundled edit wins, as in `recordOf`. An event the room holds keeps the
        // edits the room gave it: it is the object the timeline shows.
        if (
          edit &&
          !validReplacement(event) &&
          validReplacement(event, edit) &&
          room.findEventById(id) !== event
        ) {
          event.makeReplaced(edit);
        }
        this.edits.delete(id);
      }
      // Only what carries a file: a shield costs a crypto call per message.
      // Either content: `getContent()` would trust any edit attached, another sender's too.
      const carriers = messages.filter((event) =>
        [event.getOriginalContent(), displayContent(event)].some((content) =>
          Boolean(content['url'] ?? content['file']),
        ),
      );
      if (crypto) {
        await resolveShieldsInto(
          crypto,
          carriers.flatMap(shieldsToCheck),
          resolvedShields,
          { force: false, isStale: () => run !== this.run },
        );
        if (run !== this.run) return 'done';
      }
      const items: AttachmentItem[] = [];
      for (const event of carriers) {
        const shown = shownSubject(event);
        const view = projectMessage(
          client,
          room,
          event,
          shieldFor(event, shown) ?? shownShield(shown),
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
          shield: view.shield ?? null,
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
