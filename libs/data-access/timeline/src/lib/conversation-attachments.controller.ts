import { Injectable, inject, signal } from '@angular/core';
import {
  ClientEvent,
  Direction,
  Filter,
  MatrixEventEvent,
  RoomEvent,
  type EventTimelineSet,
  type MatrixClient,
  type MatrixEvent,
  type Room,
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
/** Pages a catch-up reads before it gives up and reads the list afresh. */
const CATCH_UP_CAP = 3;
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
  readonly senderId: string;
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

/** What one read or one sync's event is judged with. */
interface Reading {
  readonly client: MatrixClient;
  readonly room: Room;
  readonly crypto: ReturnType<MatrixClient['getCrypto']>;
  readonly encrypted: boolean;
  /** The server cannot see inside an encrypted event, so there it filters nothing. */
  readonly filter: Filter | undefined;
  readonly pages: Awaited<ReturnType<typeof loadHistoryPages>>;
}

/**
 * One Conversation's images, videos and files, read from its history a page at a time
 * without adding anything to the room. The homeserver filters an unencrypted room
 * (`contains_url`); an encrypted room's pages are decrypted and filtered here. Once opened
 * it also takes in what each sync brings, until it is released.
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
  /** Bumped by reset, so a superseded read or sync event lands nowhere. */
  private run = 0;
  /** The room's newest event when the newest end was last read. */
  private head: string | null = null;
  /** The newest event known to follow what is held without a gap: where a catch-up may stop. */
  private top: string | null = null;
  /** Where a catch-up could stop before a gap that is not read yet; null without one. */
  private gap: ReadonlySet<string> | null = null;
  /** A gap opened while a catch-up was reading, so that one may have missed it. */
  private again = false;
  /** Edits read before the messages they replace, which are older; see `keepNewer`. */
  private readonly edits = new Map<string, MatrixEvent>();
  /** The event behind each held item, for an edit that arrives later. */
  private readonly sources = new Map<string, MatrixEvent>();
  /** Ids a redaction named: a read in flight may still hold one as it was fetched. */
  private readonly redacted = new Set<string>();
  /** Edits a sync brought for a message a read in flight may be about to bring unedited. */
  private readonly missed: MatrixEvent[] = [];
  private listening = false;
  private catching = false;
  /** Sync events are judged one at a time, so they keep the order they came in. */
  private live: Promise<void> = Promise.resolve();

  readonly items = this.itemsSignal.asReadonly();
  readonly state = this.stateSignal.asReadonly();
  /** Messages read that could not be decrypted, so may hide an attachment. */
  readonly unreadable = this.unreadableSignal.asReadonly();

  // Not `RoomEvent.Timeline`: a thread made while scrolling back reports its old replies as
  // live. This is each event of a sync, thread replies included, under its server id.
  private readonly onEvent = (event: MatrixEvent): void => {
    const id = event.getId();
    if (event.getRoomId() !== this.key?.roomId || !id) return;
    const run = this.run;
    this.live = this.live
      .then(() => {
        if (run !== this.run) return undefined;
        // It follows the one before it; `onReset` marks where that does not hold. Not a
        // state event: a sync also sends old ones, for the members it mentions.
        if (!event.isState()) this.top = id;
        this.head = this.newestEventId();
        return this.receive(event, run);
      })
      .catch(() => undefined);
  };

  /** A gappy sync replaced the live timeline: what fell into the gap never arrives here. */
  private readonly onReset = (
    room: Room | undefined,
    timelineSet: EventTimelineSet,
  ): void => {
    if (
      room?.roomId !== this.key?.roomId ||
      timelineSet !== room?.getUnfilteredTimelineSet()
    ) {
      return;
    }
    const run = this.run;
    // In turn: after the events from before the gap, and before those from after it.
    this.live = this.live.then(() => {
      const newest = this.newestEventId();
      // The app's own trim resets the timeline too, and keeps its newest events.
      if (run !== this.run || (newest && newest === this.head)) return;
      // An earlier gap still unread: its catch-up has to reach back past this one too.
      this.gap ??= this.known();
      if (this.catching) this.again = true;
      else void this.catchUp();
    });
  };

  // The room applies an edit, or takes a redacted one off, on the events it holds, some
  // time after the sync's event.
  private readonly onReplaced = (event: MatrixEvent): void => {
    if (this.sources.get(event.getId() ?? '') !== event) return;
    const run = this.run;
    this.live = this.live
      .then(() => this.receive(event, run))
      .catch(() => undefined);
  };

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
    if (this.listening) {
      this.client?.off(ClientEvent.Event, this.onEvent);
      this.client?.off(RoomEvent.TimelineReset, this.onReset);
      this.client?.off(MatrixEventEvent.Replaced, this.onReplaced);
      this.listening = false;
    }
    this.key = null;
    this.client = null;
    this.reset();
  }

  /**
   * The panel opened: read the newest attachments, or only those newer than the held ones
   * when the room has moved on. Kept across a close, so going to a message and back does
   * not lose the place.
   */
  open(): void {
    const state = this.stateSignal();
    if (state === 'idle') {
      this.loadMore();
    } else if (
      state !== 'loading' &&
      (this.gap || this.head !== this.newestEventId())
    ) {
      void this.catchUp();
    }
  }

  loadMore(): void {
    const { client, key } = this;
    const state = this.stateSignal();
    if (!client || !key || state === 'loading' || state === 'done') return;
    if (!this.listening) {
      this.listening = true;
      client.on(ClientEvent.Event, this.onEvent);
      client.on(RoomEvent.TimelineReset, this.onReset);
      client.on(MatrixEventEvent.Replaced, this.onReplaced);
    }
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

  /** The ids a catch-up may stop at. Not `sources`: a failed catch-up leaves some unheld. */
  private known(): Set<string> {
    const known = new Set(this.itemsSignal().map((item) => item.eventId));
    if (this.top) known.add(this.top);
    return known;
  }

  private reset(): void {
    this.run++;
    this.token = null;
    this.top = null;
    this.gap = null;
    this.again = false;
    this.catching = false;
    this.edits.clear();
    this.sources.clear();
    this.redacted.clear();
    this.missed.length = 0;
    this.itemsSignal.set([]);
    this.unreadableSignal.set(0);
    this.stateSignal.set('idle');
  }

  private async reading(
    client: MatrixClient,
    roomId: string,
  ): Promise<Reading> {
    const room = client.getRoom(roomId);
    // Not an empty room: fail, so the panel offers to try again once the room has arrived.
    if (!room) throw new Error('Room not loaded');
    const crypto = client.getCrypto?.();
    const [pages, encrypted] = await Promise.all([
      loadHistoryPages(),
      isRoomEncrypted(room, crypto),
    ]);
    const filter = encrypted
      ? undefined
      : Filter.fromJson(client.getUserId(), 'attachments', {
          room: { timeline: { contains_url: true } },
        });
    return { client, room, crypto, encrypted, filter, pages };
  }

  private page(
    { client, room, filter, pages }: Reading,
    from: string | null,
  ): Promise<{ events: readonly MatrixEvent[]; nextToken: string | null }> {
    return bounded(
      pages.fetchHistoryEvents(
        client,
        room.roomId,
        from,
        Direction.Backward,
        undefined,
        filter,
      ),
    );
  }

  private async read(
    client: MatrixClient,
    roomId: string,
    run: number,
  ): Promise<'more' | 'done'> {
    const reading = await this.reading(client, roomId);
    if (run !== this.run) return 'done';
    let found = 0;
    for (let page = 0; page < PAGE_CAP && found < WANTED; page++) {
      const newestEnd = this.token === null;
      const { events, nextToken } = await this.page(reading, this.token);
      const taken = await this.take(reading, events, run);
      if (!taken) return 'done';
      if (newestEnd) this.top = events[0]?.getId() ?? null;
      found += taken.items.length;
      this.token = nextToken;
      this.put(taken.items, (held) => held.length);
      this.replay(run);
      if (taken.unreadable > 0) {
        this.unreadableSignal.update((n) => n + taken.unreadable);
      }
      if (!nextToken) return 'done';
    }
    return 'more';
  }

  /**
   * Reads from the newest event back to one already read and puts what is new above the
   * held items; the older end and its token stay. Too far to meet one: reads afresh.
   */
  private async catchUp(): Promise<void> {
    const { client, key } = this;
    if (!client || !key || this.catching) return;
    const known = this.gap ?? this.known();
    if (known.size === 0) {
      this.restart();
      return;
    }
    const run = this.run;
    this.catching = true;
    try {
      const reading = await this.reading(client, key.roomId);
      const fresh: AttachmentItem[] = [];
      let unreadable = 0;
      let top: string | null = null;
      let from: string | null = null;
      for (let page = 0; page < CATCH_UP_CAP; page++) {
        if (run !== this.run) return;
        const { events, nextToken } = await this.page(reading, from);
        const met = events.findIndex((event) => known.has(event.getId() ?? ''));
        const taken = await this.take(
          reading,
          met < 0 ? events : events.slice(0, met),
          run,
        );
        if (!taken) return;
        top ??= events[0]?.getId() ?? null;
        fresh.push(...taken.items);
        unreadable += taken.unreadable;
        if (met >= 0 || !nextToken) {
          this.head = this.newestEventId();
          this.top = top ?? this.top;
          if (!this.again) this.gap = null;
          this.put(fresh, (held) => {
            const at = held.findIndex((item) => known.has(item.eventId));
            return at < 0 ? held.length : at;
          });
          this.replay(run);
          if (unreadable > 0)
            this.unreadableSignal.update((n) => n + unreadable);
          return;
        }
        from = nextToken;
      }
      this.restart();
    } catch {
      // What is held stays; the next opening tries again. What the pages read so far
      // brought is not held, so it must not stop that catch-up.
      if (run === this.run) {
        const held = this.known();
        for (const id of this.sources.keys()) {
          if (!held.has(id)) this.sources.delete(id);
        }
      }
    } finally {
      if (run === this.run) {
        this.catching = false;
        if (this.again) {
          this.again = false;
          void this.catchUp();
        }
      }
    }
  }

  private restart(): void {
    this.reset();
    this.loadMore();
  }

  private async receive(event: MatrixEvent, run: number): Promise<void> {
    const { client, key } = this;
    if (!client || !key || run !== this.run) return;
    await client.decryptEventIfNeeded(event).catch(() => undefined);
    const reading = await this.reading(client, key.roomId);
    if (run !== this.run) return;
    // Its message is held already or was never an attachment: a read brings an older
    // message with its edit bundled.
    const edited = reading.pages.editTarget(event);
    if (edited && !this.itemsSignal().some((item) => item.eventId === edited)) {
      if (this.catching || this.stateSignal() === 'loading') {
        this.missed.push(event);
      }
      return;
    }
    // Not history that was read: an undecryptable one is not counted.
    const taken = await this.take(reading, [event], run);
    if (taken) this.put(taken.items, () => 0);
  }

  /**
   * The attachments among `events`, which are newest first. A redaction drops the held
   * item it names; an edit of a held item returns that item again, as edited. Null once
   * superseded.
   */
  private async take(
    { client, room, crypto, encrypted, pages }: Reading,
    events: readonly MatrixEvent[],
    run: number,
  ): Promise<{ items: AttachmentItem[]; unreadable: number } | null> {
    await pages.decryptBundledEdits(client, events);
    if (run !== this.run) return null;
    const messages: MatrixEvent[] = [];
    let unreadable = 0;
    for (const event of events) {
      const edited = pages.editTarget(event);
      const original = edited && this.sources.get(edited);
      if (event.isRedaction()) {
        const redacted: unknown =
          event.getAssociatedId() ?? event.getContent()['redacts'];
        if (typeof redacted === 'string') {
          this.drop(redacted);
          const unedited = this.unedit(room, redacted);
          if (unedited) messages.push(unedited);
        }
      } else if (event.isDecryptionFailure()) {
        if (!pages.isReaction(event)) unreadable++;
      } else if (original) {
        const shown = original.replacingEvent();
        // Only an edit that may replace it: any member can send one naming it. An event
        // the room holds gets its edits from the room; see `onReplaced`.
        if (
          room.findEventById(original.getId() ?? '') !== original &&
          validReplacement(original, event) &&
          (!shown || shown.getTs() <= event.getTs())
        ) {
          original.makeReplaced(event);
          messages.push(original);
        }
      } else if (edited) {
        pages.keepNewer(this.edits, event);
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
      if (run !== this.run) return null;
    }
    const shieldFor = unencryptedShieldFor(room, encrypted);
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
      if (this.redacted.has(view.id)) continue;
      const root = event.threadRootId;
      this.sources.set(view.id, event);
      items.push({
        eventId: view.id,
        senderId: view.senderId,
        senderName: view.senderName,
        ts: view.timestamp,
        media: view.media,
        shield: view.shield ?? null,
        threadRootId: root && root !== view.id ? root : null,
      });
    }
    return { items, unreadable };
  }

  /** Judges the edits a read in flight left out again, now that its items are held. */
  private replay(run: number): void {
    for (const event of this.missed.splice(0)) {
      this.live = this.live
        .then(() => this.receive(event, run))
        .catch(() => undefined);
    }
  }

  /**
   * Replaces each held item `fresh`, newest first, has again where it is. Each other one
   * goes in above the held item that follows it in `fresh`, or at `at` when none does.
   */
  private put(
    fresh: readonly AttachmentItem[],
    at: (held: readonly AttachmentItem[]) => number,
  ): void {
    const added = new Map<string, AttachmentItem>();
    for (const item of fresh) {
      // Its last place is its own: an edit brings it again above that.
      added.delete(item.eventId);
      if (!this.redacted.has(item.eventId)) added.set(item.eventId, item);
    }
    if (added.size === 0) return;
    this.itemsSignal.update((held) => {
      const next = [...held];
      let slot = at(next);
      for (const item of [...added.values()].reverse()) {
        const index = next.findIndex((other) => other.eventId === item.eventId);
        if (index < 0) {
          next.splice(slot, 0, item);
        } else {
          next[index] = item;
          // One below the slot is an older item an edit or a redaction brought again.
          slot = Math.min(slot, index);
        }
      }
      return next;
    });
  }

  /**
   * Forgets the edit `editId`, which was redacted, and returns the held message that showed
   * it, now without it. An earlier edit of that message was not kept, so it shows as sent.
   */
  private unedit(room: Room, editId: string): MatrixEvent | undefined {
    for (const [target, edit] of this.edits) {
      if (edit.getId() === editId) this.edits.delete(target);
    }
    for (const [id, source] of this.sources) {
      if (
        source.replacingEvent()?.getId() === editId &&
        room.findEventById(id) !== source
      ) {
        source.makeReplaced();
        return source;
      }
    }
    return undefined;
  }

  private drop(eventId: string): void {
    this.redacted.add(eventId);
    if (!this.sources.delete(eventId)) return;
    this.itemsSignal.update((held) =>
      held.filter((item) => item.eventId !== eventId),
    );
  }
}
