import {
  EventType,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  displayContent,
  RING_EVENT_TYPES,
  spoilerLabelOf,
  spoilerSafeText,
  validReplacement,
} from '@trinity/util/matrix';
import type { CommonTranslate } from '@trinity/runtime/i18n';
import { invitationEventId } from './invitation-event-id';
import type { NotificationEvent } from './notification-intent';

/** A ring event rings the user ('ring') or only says that a call began ('started'). */
export function callNotice(event: MatrixEvent): 'ring' | 'started' | null {
  if (!RING_EVENT_TYPES.includes(event.getType())) return null;
  return displayContent(event)?.['notification_type'] === 'ring'
    ? 'ring'
    : 'started';
}

/**
 * Narrow one SDK event into the value-only record consumed by Notifications policy.
 * `roomEncrypted` is whether the room counts as encrypted (see `RoomEncryptionFlags`);
 * `direct`, whether `m.direct` lists it ({@link directRoomIds}).
 */
export function normalizeNotificationEvent(
  accountId: string,
  event: MatrixEvent,
  room: Room,
  roomEncrypted: boolean,
  translate: CommonTranslate,
  direct = false,
): NotificationEvent {
  const senderId = event.getSender() ?? '';
  const senderName =
    event.sender?.name ?? (senderId || translate('notification.someone'));
  const content = displayContent(event);
  const call = callNotice(event);
  const rawBody = call
    ? translate(
        call === 'ring' ? 'call.ring.label' : 'notification.callStarted',
      )
    : // A notification shows unasked what a spoiler hides, and a reply's quote of one.
      typeof content?.['body'] === 'string'
      ? spoilerSafeText(content, spoilerLabelOf(translate))
      : content?.['body'];
  // Text that arrived in the clear in an encrypted room is not previewed: the
  // notification falls back to the generic "New message". The text shown is the edit's
  // when there is one, so it is the edit that must have been encrypted.
  const shown = validReplacement(event) ?? event;
  const previewable =
    typeof rawBody === 'string' &&
    (call !== null || shown.isEncrypted() || !roomEncrypted);
  return Object.freeze({
    accountId,
    roomId: room.roomId,
    eventId: event.getId() ?? '',
    senderId,
    senderName,
    roomName: room.name || null,
    direct,
    body: previewable ? rawBody : null,
    kind: typeof rawBody === 'string' ? 'message' : 'unsupported',
  });
}

/** An invitation as a notification: `event` is the account's own `invite` member event. */
export function normalizeInvitation(
  accountId: string,
  event: MatrixEvent,
  room: Room,
  translate: CommonTranslate,
): NotificationEvent {
  const senderId = event.getSender() ?? '';
  const direct = event.getContent()['is_direct'] === true;
  return Object.freeze({
    accountId,
    roomId: room.roomId,
    eventId: invitationEventId(room.roomId),
    senderId,
    senderName:
      room.getMember(senderId)?.name ||
      senderId ||
      translate('notification.someone'),
    roomName: room.name || null,
    direct,
    body: translate('notification.invited', {
      kind: room.isSpaceRoom() ? 'space' : direct ? 'dm' : 'room',
    }),
    kind: 'message',
  });
}

/** The people the `m.direct` account data lists each room under, by room id. */
export function directContacts(
  client: MatrixClient,
): ReadonlyMap<string, readonly string[]> {
  const map =
    client
      .getAccountData(EventType.Direct)
      ?.getContent<Record<string, unknown>>() ?? {};
  const contacts = new Map<string, string[]>();
  for (const [userId, roomIds] of Object.entries(map)) {
    if (!Array.isArray(roomIds)) continue;
    for (const roomId of roomIds) {
      if (typeof roomId !== 'string') continue;
      contacts.set(roomId, [...(contacts.get(roomId) ?? []), userId]);
    }
  }
  return contacts;
}

/** Room ids the `m.direct` account data lists as DMs. */
export function directRoomIds(client: MatrixClient): ReadonlySet<string> {
  return new Set(directContacts(client).keys());
}
