import { Injectable, inject, signal } from '@angular/core';
import {
  EventType,
  MatrixEvent,
  SearchOrderBy,
  type IRoomEvent,
  type ISearchRequestBody,
  type ISearchResponse,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import { Observable, defer } from 'rxjs';
import {
  RoomEncryptionFlags,
  isDisplayableMessage,
  isRoomEncrypted,
  type SpoilerLabel,
  spoilerSafeText,
} from '@trinity/util/matrix';
import { SPOILER_LABEL } from '@trinity/runtime/i18n';
import type { MessageShield } from './message-presentation';
import {
  checkShields,
  rowShieldFor,
  shieldChanges,
  shownContent,
  unencryptedShieldFor,
} from './shields';
import type { ConversationKey } from './conversation-messages';
import type { ScanState } from './history-scan';
import { OlderMessageScan } from './older-message-search';

/** A single message that matched an in-conversation search. */
export interface MessageHit {
  readonly eventId: string;
  readonly roomId: string;
  /** The room's name, for a hit from another room. */
  readonly roomName: string;
  readonly sender: string;
  readonly senderName: string;
  readonly senderAvatarMxc: string | null;
  readonly body: string;
  readonly ts: number;
  readonly snippet: string;
  /** The mark for the message's text, as its timeline row carries it. */
  readonly shield: MessageShield | null;
  /** The thread the message is in, for an older message; null for the others. */
  readonly threadRootId: string | null;
}

/** Search result over the active conversation's loaded, decrypted timeline. */
export interface LoadedMessageSearch {
  readonly hits: readonly MessageHit[];
  readonly scanned: number;
  readonly encrypted: boolean;
  readonly serverAvailable: boolean;
}

/** Search result over the conversation's older messages, read by a history scan. */
export interface OlderMessageSearch {
  readonly state: ScanState;
  readonly reachedTs: number | null;
  readonly scanned: number;
  readonly unreadable: number;
  /** Newest first. */
  readonly hits: readonly MessageHit[];
}

/**
 * Narrows a search. `all-rooms` asks the homeserver across every joined room it can index,
 * which cannot find an encrypted message; `sender` keeps one author's messages.
 */
export interface MessageSearchFilter {
  readonly scope?: 'room' | 'all-rooms';
  readonly sender?: string | null;
}

/** One server-side full-history page for an unencrypted conversation. */
export interface ServerMessageSearch {
  readonly hits: readonly MessageHit[];
  readonly count: number;
  readonly nextBatch: string | null;
  /** True when nothing was searched because the room counts as encrypted. */
  readonly encrypted?: boolean;
}

/**
 * Conversation-owned message search. Loaded E2EE-safe matching is synchronous over
 * decrypted events; network search is a cold, cancellable Observable; older messages are
 * read by a history scan that loads on demand.
 */
@Injectable()
export class ConversationSearchController {
  private key: ConversationKey | null = null;
  private client: MatrixClient | null = null;
  private encryption = new RoomEncryptionFlags();
  /** Bumps when the crypto store answers "encrypted", so a search reading it re-runs. */
  private readonly encryptionAnswered = signal(0);
  private readonly older = new OlderMessageScan();
  private readonly spoiler = inject(SPOILER_LABEL);

  /** Bind this controller to one immutable Conversation child. */
  attach(key: ConversationKey, client: MatrixClient): void {
    this.key = Object.freeze({ ...key });
    this.client = client;
    const encryption = new RoomEncryptionFlags();
    this.encryption = encryption;
    void encryption
      .refresh(client.getCrypto?.(), key.roomId)
      .then((encrypted) => {
        if (encrypted && this.encryption === encryption) {
          this.encryptionAnswered.update((n) => n + 1);
        }
      });
    this.older.attach(key, client);
  }

  /** Retired handles fail closed rather than following the Active Account. */
  release(): void {
    this.key = null;
    this.client = null;
    this.older.release();
  }

  searchLoaded(
    query: string,
    sender: string | null = null,
  ): LoadedMessageSearch {
    this.encryptionAnswered();
    shieldChanges();
    const empty: LoadedMessageSearch = {
      hits: [],
      scanned: 0,
      encrypted: false,
      serverAvailable: true,
    };
    const context = this.context();
    if (!context) {
      return empty;
    }
    const { key, client } = context;
    const room = client.getRoom(key.roomId);
    if (!room) {
      return empty;
    }
    const encrypted = this.encryption.isEncrypted(room);
    const qLower = query.trim().toLowerCase();
    const hits: MessageHit[] = [];
    const rowShield = rowShieldFor(room, encrypted);
    const found: MatrixEvent[] = [];
    let scanned = 0;
    for (const event of room.getLiveTimeline().getEvents()) {
      if (
        !isDisplayableMessage(event) ||
        event.isRedacted() ||
        event.isDecryptionFailure()
      ) {
        continue;
      }
      scanned++;
      const body = searchedText(shownContent(event), this.spoiler);
      const from = event.getSender() ?? '';
      if (!matches(body, from, qLower, sender)) {
        continue;
      }
      found.push(event);
      hits.push(
        hitOf(room, qLower, {
          eventId: event.getId() ?? '',
          sender: from,
          body,
          ts: event.getTs(),
          shield: rowShield(event),
          threadRootId: null,
        }),
      );
    }
    void checkShields(client, found);
    hits.sort((a, b) => b.ts - a.ts);
    return { hits, scanned, encrypted, serverAvailable: !encrypted };
  }

  /** Reads what the history scan has found; idle until one is started or resumed. */
  searchOlder(query: string, sender: string | null = null): OlderMessageSearch {
    const scan = this.older.scan();
    if (!scan) {
      return {
        state: this.older.waiting(),
        reachedTs: null,
        scanned: 0,
        unreadable: 0,
        hits: [],
      };
    }
    const qLower = query.trim().toLowerCase();
    const context = this.context();
    const room = context?.client.getRoom(context.key.roomId);
    const hits = room
      ? scan
          .records()
          .map((record) => ({
            ...record,
            body: searchedText(
              { body: record.body, formatted_body: record.spoilerHtml },
              this.spoiler,
            ),
          }))
          .filter((record) =>
            matches(record.body, record.sender, qLower, sender),
          )
          .map((record) => hitOf(room, qLower, record))
          .sort((a, b) => b.ts - a.ts)
      : [];
    return {
      state: scan.state(),
      reachedTs: scan.reachedTs(),
      scanned: scan.scanned(),
      unreadable: scan.unreadable(),
      hits,
    };
  }

  /** Starts or resumes reading the history of an encrypted conversation. */
  startOlderSearch(): void {
    const context = this.context();
    const room = context?.client.getRoom(context.key.roomId);
    if (room && this.encryption.isEncrypted(room)) {
      this.older.start();
    }
  }

  stopOlderSearch(): void {
    this.older.stop();
  }

  searchServer(
    term: string,
    nextBatch?: string,
    filter: MessageSearchFilter = {},
  ): Observable<ServerMessageSearch> {
    const empty: ServerMessageSearch = { hits: [], count: 0, nextBatch: null };
    const trimmed = term.trim();
    return defer(async () => {
      const context = this.context();
      if (!context || !trimmed) {
        return empty;
      }
      const { key, client } = context;
      const room = client.getRoom(key.roomId);
      if (!room) {
        return empty;
      }
      const allRooms = filter.scope === 'all-rooms';
      if (
        !allRooms &&
        (await isRoomEncrypted(room, client.getCrypto?.(), this.encryption))
      ) {
        return { ...empty, encrypted: true };
      }
      const body: ISearchRequestBody = {
        search_categories: {
          room_events: {
            search_term: trimmed,
            keys: ['content.body'],
            filter: {
              ...(allRooms ? {} : { rooms: [key.roomId] }),
              ...(filter.sender ? { senders: [filter.sender] } : {}),
            },
            order_by: SearchOrderBy.Recent,
            event_context: {
              before_limit: 0,
              after_limit: 0,
              include_profile: true,
            },
          },
        },
      };
      const response = await client.search(
        nextBatch ? { body, next_batch: nextBatch } : { body },
      );
      // A hit may lie in a room that is encrypted now, or that the homeserver only claims.
      const found = response.search_categories.room_events.results ?? [];
      await this.encryption.refreshAll(
        client.getCrypto?.(),
        new Set(found.map((entry) => entry.result.room_id)),
      );
      return mapServerResponse(
        (roomId) => client.getRoom(roomId)?.name ?? roomId,
        (event) => this.serverHitShield(client, event),
        trimmed,
        response,
        this.spoiler,
      );
    });
  }

  /** What the homeserver can read was not encrypted, whatever type it says the event has. */
  private serverHitShield(
    client: MatrixClient,
    event: IRoomEvent,
  ): MessageShield | null {
    const room = client.getRoom(event.room_id);
    if (!room) return null;
    const { event_id, room_id, sender, origin_server_ts, content } = event;
    return unencryptedShieldFor(
      room,
      this.encryption.isEncrypted(room),
    )(
      new MatrixEvent({
        event_id,
        room_id,
        sender,
        origin_server_ts,
        content,
        type: EventType.RoomMessage,
      }),
    );
  }

  private context(): {
    readonly key: ConversationKey;
    readonly client: MatrixClient;
  } | null {
    return this.key && this.client
      ? { key: this.key, client: this.client }
      : null;
  }
}

/**
 * The text of a message that search matches and shows: its own words, with a spoiler as its
 * label and without the quote a reply carries, which may hold one. A hit would otherwise
 * show what a message hides, or say that it holds the term.
 */
function searchedText(
  content: Readonly<Record<string, unknown>>,
  spoiler: SpoilerLabel,
): string {
  return typeof content['body'] === 'string'
    ? spoilerSafeText(content, spoiler)
    : '';
}

function matches(
  body: string,
  from: string,
  qLower: string,
  sender: string | null,
): boolean {
  return (
    !!qLower &&
    body.toLowerCase().includes(qLower) &&
    (!sender || from === sender)
  );
}

function hitOf(
  room: Room,
  qLower: string,
  message: Pick<
    MessageHit,
    'eventId' | 'sender' | 'body' | 'ts' | 'shield' | 'threadRootId'
  >,
): MessageHit {
  const member = room.getMember(message.sender);
  return {
    eventId: message.eventId,
    roomId: room.roomId,
    roomName: room.name,
    sender: message.sender,
    senderName: member?.name ?? message.sender,
    senderAvatarMxc: member?.getMxcAvatarUrl() ?? null,
    body: message.body,
    ts: message.ts,
    snippet: buildSnippet(message.body, qLower),
    shield: message.shield,
    threadRootId: message.threadRootId,
  };
}

function mapServerResponse(
  roomName: (roomId: string) => string,
  shieldOf: (event: IRoomEvent) => MessageShield | null,
  term: string,
  response: ISearchResponse,
  spoiler: SpoilerLabel,
): ServerMessageSearch {
  const category = response.search_categories.room_events;
  const qLower = term.toLowerCase();
  const terms = qLower.split(/\s+/);
  const results = category.results ?? [];
  const hits = results.flatMap<MessageHit>((entry) => {
    const event = entry.result;
    const sender = event.sender;
    const profile = entry.context?.profile_info?.[sender];
    const body = searchedText(event.content, spoiler);
    // The homeserver matched the plain body, which holds what a spoiler hides and what a
    // reply quotes. Text read as it is stays a hit as the homeserver judged it, by stem and
    // in any order; text read differently must still hold every word.
    const found = body.toLowerCase();
    if (
      body !== event.content['body'] &&
      !terms.every((word) => found.includes(word))
    ) {
      return [];
    }
    return {
      eventId: event.event_id,
      roomId: event.room_id,
      roomName: roomName(event.room_id),
      sender,
      senderName: profile?.displayname ?? sender,
      senderAvatarMxc: profile?.avatar_url ?? null,
      body,
      ts: event.origin_server_ts,
      snippet: buildSnippet(body, qLower),
      shield: shieldOf(event),
      threadRootId: null,
    };
  });
  return {
    hits,
    // Less the hits left out above, which the homeserver counted.
    count: (category.count ?? results.length) - (results.length - hits.length),
    nextBatch: category.next_batch ?? null,
  };
}

const SNIPPET_RADIUS = 60;

function buildSnippet(body: string, qLower: string): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (!qLower) {
    return flat.length > SNIPPET_RADIUS * 2
      ? `${flat.slice(0, SNIPPET_RADIUS * 2)}…`
      : flat;
  }
  const at = flat.toLowerCase().indexOf(qLower);
  if (at < 0) {
    return flat;
  }
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(flat.length, at + qLower.length + SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${
    end < flat.length ? '…' : ''
  }`;
}
