import { inject, type WritableSignal } from '@angular/core';
import {
  MatrixClientService,
  isServerSync,
} from '@trinity/data-access/matrix-client';
import { commonTranslator } from '@trinity/runtime/i18n';
import { isThreadReply, RoomEncryptionFlags } from '@trinity/util/matrix';
import type { LatestToken } from '@trinity/util/ui';
import { KnownMembership, type MatrixClient, type Room } from 'matrix-js-sdk';
import type { EventEncryptionInfo } from 'matrix-js-sdk/lib/crypto-api';
import {
  defer,
  from,
  mergeMap,
  switchMap,
  takeWhile,
  toArray,
  type Observable,
  type ObservableInput,
} from 'rxjs';
import {
  callNotice,
  normalizeNotificationEvent,
} from '../matrix-notification-event.adapter';
import { NOTIFICATION_TEXT } from '../notification-text.port';
import { inboxPreview, type InboxPreview, type InboxRow } from './inbox-rows';
import {
  checkInboxEvent,
  hasReadOnDevice,
  inboxOrigin,
  lookUpIndexedEvent,
  mapInboxEvent,
  withinStepLimit,
  type IndexedEventLookup,
} from './matrix-inbox.adapter';
import type { MentionRecord } from './mention-index-store';
import { isPlainEventId, type NotificationEntry } from './notifications-page';

const MAX_CONCURRENT_DECRYPTIONS = 4;

/** One refresh or Load more, tied to the client it started on. */
export interface Load {
  readonly client: MatrixClient;
  readonly accountId: string;
  readonly token: LatestToken;
  /** The record switch is off: the inbox uses the server's list only. */
  readonly useIndex: boolean;
}

export interface ServerRow {
  readonly row: InboxRow;
  readonly highlighted: boolean;
  readonly undecryptable: boolean;
}

export type Judged =
  | ({ readonly kind: 'shown' } & ServerRow)
  | { readonly kind: 'dropped'; readonly eventId: string }
  | { readonly kind: 'skipped' };

/** Decides what one server entry or index record becomes in the inbox. */
export class InboxJudge {
  private readonly matrix = inject(MatrixClientService);
  private readonly text = inject(NOTIFICATION_TEXT, { optional: true });
  private readonly translate = commonTranslator();

  constructor(
    private readonly isCurrent: (token: LatestToken) => boolean,
    private readonly awaitingSync: WritableSignal<string | null>,
  ) {}

  /** Stops starting work once the load is stale; unsubscribing cancels it outright. */
  judgeAll<T extends { readonly roomId: string }>(
    load: Load,
    items: readonly T[],
    judge: (item: T, flags: RoomEncryptionFlags) => ObservableInput<Judged>,
  ): Observable<readonly Judged[]> {
    return defer(() => this.encryptionFlags(load, items)).pipe(
      switchMap((flags) =>
        from(items).pipe(
          mergeMap((item) => judge(item, flags), MAX_CONCURRENT_DECRYPTIONS),
          takeWhile(() => this.isCurrent(load.token)),
          toArray(),
        ),
      ),
    );
  }

  /** Asked up front: a concurrent `refresh` for the same room answers without waiting. */
  private async encryptionFlags(
    load: Load,
    items: readonly { readonly roomId: string }[],
  ): Promise<RoomEncryptionFlags> {
    const flags = new RoomEncryptionFlags();
    const crypto = load.client.getCrypto();
    const rooms = new Set(items.map((item) => item.roomId));
    await Promise.all(
      [...rooms].map((id) =>
        // An unanswered room stays unanswered in `flags`, which previews no clear text.
        withinStepLimit(flags.refresh(crypto, id)).catch(() => false),
      ),
    );
    return flags;
  }

  judgeEntry(
    load: Load,
    flags: RoomEncryptionFlags,
    entry: NotificationEntry,
  ): Promise<Judged> {
    return this.judge(load, flags, entry, entry.read, () =>
      Promise.resolve({
        kind: 'found',
        event: mapInboxEvent(load.client, entry.raw, entry.roomId),
      }),
    );
  }

  judgeRecord(
    load: Load,
    flags: RoomEncryptionFlags,
    record: MentionRecord,
  ): Promise<Judged> {
    // Live sync recorded this, and the view puts event IDs in a CSS selector.
    if (!isPlainEventId(record.eventId)) {
      return Promise.resolve({ kind: 'skipped' });
    }
    return this.judge(load, flags, record, false, () =>
      lookUpIndexedEvent(load.client, record.roomId, record.eventId),
    );
  }

  private async judge(
    load: Load,
    flags: RoomEncryptionFlags,
    at: {
      readonly eventId: string;
      readonly roomId: string;
      readonly ts: number;
    },
    serverRead: boolean,
    read: () => Promise<IndexedEventLookup>,
  ): Promise<Judged> {
    const { client, accountId } = load;
    const { eventId, roomId, ts } = at;
    const shown = (
      preview: InboxPreview,
      room: Room | null,
      senderName: string | null = null,
      threadRootId: string | null = null,
      highlighted = false,
      undecryptable = false,
      origin: EventEncryptionInfo | null = null,
    ): Judged => {
      if (
        (!room || preview.kind === 'unavailable') &&
        !this.matrix.serverSynced(accountId) &&
        this.isCurrent(load.token)
      ) {
        this.awaitingSync.set(accountId);
      }
      return {
        kind: 'shown',
        highlighted,
        undecryptable,
        row: {
          accountId,
          eventId,
          roomId,
          roomName: room?.name || roomId,
          senderName,
          ts,
          preview,
          origin,
          // The server's flag can be stale in a room with threads, so the device has a say too.
          unread: !serverRead && !hasReadOnDevice(room, accountId, eventId, ts),
          threadRootId,
        },
      };
    };
    const unavailable = (): Judged =>
      shown({ kind: 'unavailable' }, client.getRoom(roomId));
    const synced = (): boolean =>
      isServerSync(client.getSyncState(), client.getSyncStateData());
    // Before a sync with the server a room can merely look absent, so nothing is deleted yet.
    const gone = (): Judged =>
      synced() ? { kind: 'dropped', eventId } : unavailable();

    try {
      const membership = client.getRoom(roomId)?.getMyMembership();
      if (synced()) {
        // The SDK swallows sync processing errors and still reads as synced, so a room missing
        // from the client doesn't show the person left: hide its row and keep its record.
        if (!membership) return { kind: 'skipped' };
        if (
          membership === KnownMembership.Leave ||
          membership === KnownMembership.Ban
        ) {
          return gone();
        }
      }
      const found = await read();
      if (found.kind === 'gone') return gone();
      if (found.kind === 'unreachable') return unavailable();

      const senderId = found.event.getSender() ?? '';
      if (client.isUserIgnored(senderId)) return { kind: 'skipped' };

      const check = await checkInboxEvent(client, found.event);
      if (check.kind === 'dropped') return gone();

      const { event } = check;
      const room = client.getRoom(roomId);
      const rootId = event.threadRootId;
      // A plain reply to a thread root carries the root's id too, and opens in the room.
      const threadRootId =
        rootId !== eventId &&
        isPlainEventId(rootId) &&
        (!room || isThreadReply(event, room))
          ? rootId
          : null;
      const senderName = room?.getMember(senderId)?.name ?? (senderId || null);
      if (check.kind === 'undecryptable') {
        return shown(
          check.editOnly ? { kind: 'unavailable' } : { kind: 'encrypted' },
          room,
          senderName,
          threadRootId,
          false,
          true,
        );
      }
      return shown(
        room
          ? inboxPreview(
              this.text?.mode() ?? 'show',
              normalizeNotificationEvent(
                accountId,
                event,
                room,
                // A store that couldn't answer may mean encrypted, and this load won't re-ask.
                flags.isEncrypted(room) || !flags.answered(roomId),
                this.translate,
              ).body,
              callNotice(event),
            )
          : { kind: 'unavailable' },
        room,
        senderName,
        threadRootId,
        check.highlighted,
        false,
        await inboxOrigin(client, event),
      );
    } catch {
      return unavailable();
    }
  }
}
