import {
  EventType,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  displayContent,
  hasSpoiler,
  RING_EVENT_TYPES,
  spoilerLabelOf,
  spoilerSafeText,
  validReplacement,
} from '@trinity/util/matrix';
import type { CommonTranslate } from '@trinity/runtime/i18n';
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
    : // A notification shows unasked what the message hides until it is clicked.
      content && hasSpoiler(content)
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

/** Room ids the `m.direct` account data lists as DMs. */
export function directRoomIds(client: MatrixClient): ReadonlySet<string> {
  const map =
    client
      .getAccountData(EventType.Direct)
      ?.getContent<Record<string, unknown>>() ?? {};
  const ids = new Set<string>();
  for (const roomIds of Object.values(map)) {
    if (!Array.isArray(roomIds)) continue;
    for (const roomId of roomIds) {
      if (typeof roomId === 'string') ids.add(roomId);
    }
  }
  return ids;
}
