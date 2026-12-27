import {
  Injectable,
  computed,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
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
  externalLinks,
  isRoomEncrypted,
  isThreadReply,
  validReplacement,
} from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import { editTarget } from './event-target';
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

/**
 * What one {@link ConversationAttachmentsController.loadMore} tries to add: attachments, or
 * messages with links where it reads an unencrypted room's text. A message with links never
 * counts towards the attachments, so a chatty room reads as far for them as it did without.
 */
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

/** A sign that a text may show a link; rendering it finds them. */
const MAY_LINK = /https?:/i;

/** One attachment of a room's history, newest first in {@link ConversationAttachmentsController.items}. */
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

/**
 * A text message of a room's history and the links it shows, newest first in
 * {@link ConversationAttachmentsController.links}.
 */
export interface LinkItem extends Omit<AttachmentItem, 'media'> {
  /** Each `http(s)` address the message links to, once, in the order shown. */
  readonly urls: readonly string[];
}

type Held = AttachmentItem | LinkItem;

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
  /**
   * An unencrypted room's messages, for those `filter` leaves out. The files come too: the
   * SDK sends no `contains_url: false`.
   */
  readonly textFilter: Filter | undefined;
  readonly pages: Awaited<ReturnType<typeof loadHistoryPages>>;
}

/** How far back one reading of the history has got. */
interface Lane {
  /** Where its next read starts; null reads from the newest event. */
  token: string | null;
  readonly state: WritableSignal<AttachmentsState>;
  readonly texts: boolean;
}

const isLinks = (item: Held): item is LinkItem => 'urls' in item;

/**
 * One Conversation's images, videos and files, read from its history a page at a time
 * without adding anything to the room. The homeserver filters an unencrypted room
 * (`contains_url`); an encrypted room's pages are decrypted and filtered here. Once opened
 * it also takes in what each sync brings, until it is released.
 *
 * The links of text messages come from the same pages in an encrypted room. An unencrypted
 * room's filtered pages hold no text, so there {@link loadMore} reads the messages apart,
 * and only when asked for links.
 */
@Injectable()
export class ConversationAttachmentsController {
  private readonly pipeline = inject(MediaPipeline);
  private readonly spoiler = inject(SPOILER_LABEL);
  /** Attachments and messages with links together, each kind newest first. */
  private readonly held = signal<readonly Held[]>([]);
  private readonly files: Lane = {
    token: null,
    state: signal<AttachmentsState>('idle'),
    texts: false,
  };
  /** Only read in an unencrypted room. */
  private readonly texts: Lane = {
    token: null,
    state: signal<AttachmentsState>('idle'),
    texts: true,
  };
  /** The room read last was unencrypted, so its links are in {@link texts}. */
  private readonly split = signal(false);
  private readonly unreadableSignal = signal(0);
  private key: ConversationKey | null = null;
  private client: MatrixClient | null = null;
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

  readonly items = computed(() =>
    this.held().filter((item): item is AttachmentItem => !isLinks(item)),
  );
  readonly state = this.files.state.asReadonly();
  /** Not a held message an edit left without links. */
  readonly links = computed(() =>
    this.held().filter(
      (item): item is LinkItem => isLinks(item) && item.urls.length > 0,
    ),
  );
  /** As {@link state}, for the reading the links come from. */
  readonly linksState = computed(() =>
    (this.split() ? this.texts : this.files).state(),
  );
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
    const state = this.state();
    if (state === 'idle') {
      this.loadMore();
    } else if (
      state !== 'loading' &&
      (this.gap || this.head !== this.newestEventId())
    ) {
      void this.catchUp();
    }
  }

  /** `links`: read on for the links, which is another reading in an unencrypted room. */
  loadMore(links = false): void {
    const { client, key } = this;
    const lane = links && this.split() ? this.texts : this.files;
    const state = lane.state();
    if (!client || !key || state === 'loading' || state === 'done') return;
    if (!this.listening) {
      this.listening = true;
      client.on(ClientEvent.Event, this.onEvent);
      client.on(RoomEvent.TimelineReset, this.onReset);
      client.on(MatrixEventEvent.Replaced, this.onReplaced);
    }
    const run = this.run;
    if (lane.token === null) this.head = this.newestEventId();
    lane.state.set('loading');
    this.read(client, key.roomId, run, lane).then(
      (next) => {
        if (run === this.run) lane.state.set(next);
      },
      () => {
        if (run === this.run) lane.state.set('failed');
      },
    );
  }

  private newestEventId(): string | null {
    const room = this.key && this.client?.getRoom(this.key.roomId);
    return room?.getLiveTimeline().getEvents().at(-1)?.getId() ?? null;
  }

  /** The ids a catch-up may stop at. Not `sources`: a failed catch-up leaves some unheld. */
  private known(): Set<string> {
    const known = new Set(this.held().map((item) => item.eventId));
    if (this.top) known.add(this.top);
    return known;
  }

  private reset(): void {
    this.run++;
    this.split.set(false);
    for (const lane of [this.files, this.texts]) {
      lane.token = null;
      lane.state.set('idle');
    }
    this.top = null;
    this.gap = null;
    this.again = false;
    this.catching = false;
    this.edits.clear();
    this.sources.clear();
    this.redacted.clear();
    this.missed.length = 0;
    this.held.set([]);
    this.unreadableSignal.set(0);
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
    const [filter, textFilter] = encrypted
      ? []
      : [{ contains_url: true }, { types: ['m.room.message'] }].map(
          (timeline) =>
            Filter.fromJson(client.getUserId(), 'attachments', {
              room: { timeline },
            }),
        );
    return { client, room, crypto, encrypted, filter, textFilter, pages };
  }

  private page(
    { client, room, filter, textFilter, pages }: Reading,
    lane: Lane,
    from: string | null,
  ): Promise<{ events: readonly MatrixEvent[]; nextToken: string | null }> {
    return bounded(
      pages.fetchHistoryEvents(
        client,
        room.roomId,
        from,
        Direction.Backward,
        undefined,
        lane.texts ? textFilter : filter,
      ),
    );
  }

  private async read(
    client: MatrixClient,
    roomId: string,
    run: number,
    lane: Lane,
  ): Promise<'more' | 'done'> {
    const reading = await this.reading(client, roomId);
    if (run !== this.run) return 'done';
    this.split.set(!reading.encrypted);
    let found = 0;
    for (let page = 0; page < PAGE_CAP && found < WANTED; page++) {
      const newestEnd = lane.token === null;
      const { events, nextToken } = await this.page(reading, lane, lane.token);
      const taken = await this.take(reading, events, run, lane.texts);
      if (!taken) return 'done';
      if (newestEnd) this.top = events[0]?.getId() ?? null;
      found += taken.items.filter(
        (item) => isLinks(item) === lane.texts,
      ).length;
      lane.token = nextToken;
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
      const fresh: Held[] = [];
      let unreadable = 0;
      let top: string | null = null;
      for (const lane of [this.files, this.texts]) {
        if (lane.texts && (reading.encrypted || lane.state() === 'idle')) break;
        const newer = await this.newer(reading, lane, known, run);
        if (!newer) return;
        if (newer === 'far') {
          this.restart();
          return;
        }
        fresh.push(...newer.items);
        unreadable += newer.unreadable;
        top ??= newer.top;
      }
      this.head = this.newestEventId();
      this.top = top ?? this.top;
      if (!this.again) this.gap = null;
      this.put(fresh, (held) => {
        const at = held.findIndex((item) => known.has(item.eventId));
        return at < 0 ? held.length : at;
      });
      this.replay(run);
      if (unreadable > 0) this.unreadableSignal.update((n) => n + unreadable);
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

  /**
   * What `lane` holds above the first event in `known`, and its newest event. `far` when its
   * pages do not reach one; null once superseded.
   */
  private async newer(
    reading: Reading,
    lane: Lane,
    known: ReadonlySet<string>,
    run: number,
  ): Promise<
    { items: Held[]; unreadable: number; top: string | null } | 'far' | null
  > {
    const items: Held[] = [];
    let unreadable = 0;
    let top: string | null = null;
    let from: string | null = null;
    for (let page = 0; page < CATCH_UP_CAP; page++) {
      if (run !== this.run) return null;
      const { events, nextToken } = await this.page(reading, lane, from);
      const met = events.findIndex((event) => known.has(event.getId() ?? ''));
      const taken = await this.take(
        reading,
        met < 0 ? events : events.slice(0, met),
        run,
        lane.texts,
      );
      if (!taken) return null;
      top ??= events[0]?.getId() ?? null;
      items.push(...taken.items);
      unreadable += taken.unreadable;
      if (met >= 0 || !nextToken) return { items, unreadable, top };
      from = nextToken;
    }
    return 'far';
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
    // shortcut: an edit that gives a message its first link is left out until the list is
    // read afresh, upgrade if links added by edits are missed in practice.
    const edited = editTarget(event);
    if (edited && !this.held().some((item) => item.eventId === edited)) {
      if (
        this.catching ||
        [this.files, this.texts].some((lane) => lane.state() === 'loading')
      ) {
        this.missed.push(event);
      }
      return;
    }
    // Not history that was read: an undecryptable one is not counted.
    const taken = await this.take(reading, [event], run);
    if (taken) this.put(taken.items, () => 0);
  }

  /**
   * The attachments and the messages with links among `events`, which are newest first. A
   * redaction drops the held item it names; an edit of a held item returns that item again,
   * as edited. Null once superseded.
   *
   * `linksOnly` leaves the attachments to the other reading: put from this one, where they
   * stand in another order, they would move the links around them.
   */
  private async take(
    { client, room, crypto, encrypted, pages }: Reading,
    events: readonly MatrixEvent[],
    run: number,
    linksOnly = false,
  ): Promise<{ items: Held[]; unreadable: number } | null> {
    await pages.decryptBundledEdits(client, events);
    if (run !== this.run) return null;
    const messages: MatrixEvent[] = [];
    let unreadable = 0;
    for (const event of events) {
      // No row shows a state event as a message, so it shares no file or link.
      if (event.isState()) continue;
      const edited = editTarget(event);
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
      const key = pages.editKey(id, event.getSender());
      const edit = this.edits.get(key);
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
      this.edits.delete(key);
    }
    // Only what carries a file or may link, and what is held, which an edit may have left
    // with neither: a shield costs a crypto call per message, a text one rendering.
    // Either content: `getContent()` would trust any edit attached, another sender's too.
    const carriers = messages.filter(
      (event) =>
        this.sources.has(event.getId() ?? '') ||
        [event.getOriginalContent(), displayContent(event)].some(
          (content) =>
            Boolean(content['url'] ?? content['file']) ||
            MAY_LINK.test(`${content['body']} ${content['formatted_body']}`),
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
    const items: Held[] = [];
    for (const event of carriers) {
      const shown = shownSubject(event);
      const view = projectMessage(
        client,
        room,
        event,
        shieldFor(event, shown) ?? shownShield(shown),
        encrypted,
        this.pipeline,
        this.spoiler,
      );
      if (!view || this.redacted.has(view.id)) continue;
      if (linksOnly && view.media) continue;
      // A voice message is a message spoken, not a file shared.
      const media =
        view.media && !view.media.isVoice && ATTACHMENT_KINDS.has(view.kind)
          ? view.media
          : null;
      // shortcut: a caption's links are not listed (the timeline does not link them either),
      // upgrade if captions become linked.
      const urls = view.html ? externalLinks(view.html) : [];
      // A held message is put again though an edit left it nothing to list.
      if (!media && urls.length === 0 && !this.sources.has(view.id)) continue;
      this.sources.set(view.id, event);
      const item = {
        eventId: view.id,
        senderId: view.senderId,
        senderName: view.senderName,
        ts: view.timestamp,
        shield: view.shield ?? null,
        threadRootId: isThreadReply(event, room)
          ? (event.threadRootId ?? null)
          : null,
      };
      items.push(media ? { ...item, media } : { ...item, urls });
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
    fresh: readonly Held[],
    at: (held: readonly Held[]) => number,
  ): void {
    const added = new Map<string, Held>();
    for (const item of fresh) {
      // Its last place is its own: an edit brings it again above that.
      added.delete(item.eventId);
      if (!this.redacted.has(item.eventId)) added.set(item.eventId, item);
    }
    if (added.size === 0) return;
    this.held.update((held) => {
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
    for (const [key, edit] of this.edits) {
      if (edit.getId() === editId) this.edits.delete(key);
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
    this.held.update((held) => held.filter((item) => item.eventId !== eventId));
  }
}
