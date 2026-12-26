import {
  NotificationCountType,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type Thread,
} from 'matrix-js-sdk';
import {
  initialOf,
  messagePreview,
  type SpoilerLabel,
} from '@trinity/util/matrix';
import { shownContent, shownSubject } from './shields';
import type { MessageShield } from './message-presentation';
import type { ThreadParticipant, ThreadSummary } from './conversation-threads';

/** Most participant avatars shown in a summary cluster before "+N". */
const MAX_PARTICIPANTS = 8;

/**
 * A compact fingerprint of every input {@link summaryFor} reads that can
 * change for a thread: its reply count (also tracks new participants), its root and
 * latest-reply events (id/timestamp/redaction/decryption/body/sender + resolved name, so
 * edits and redactions are caught) and its unread counts. The summary is rebuilt only
 * when this changes.
 */
export function threadSummaryRevision(room: Room, thread: Thread): string {
  const latest = thread.replyToEvent;
  const unread = threadUnread(room, thread.id);
  return [
    thread.id,
    String(thread.length),
    threadEventSignature(room, thread.rootEvent ?? null),
    // The SDK falls back to the root when every reply is redacted; mirror
    // summaryFor and treat that as "no latest reply".
    latest && latest.getId() !== thread.id
      ? threadEventSignature(room, latest)
      : '',
    String(unread.count),
    unread.highlight ? '1' : '0',
  ].join('\x1f');
}

/** Signature of a thread root/reply event for {@link threadSummaryRevision}. */
function threadEventSignature(room: Room, event: MatrixEvent | null): string {
  if (!event) {
    return '';
  }
  const sender = event.getSender() ?? '';
  return [
    event.getId() ?? '',
    String(event.getTs()),
    event.isRedacted() ? 'r' : '',
    event.isDecryptionFailure() ? 'd' : '',
    String(shownContent(event)['body'] ?? ''),
    String(shownContent(event)['formatted_body'] ?? ''),
    sender,
    room.getMember(sender)?.name ?? sender,
  ].join('\x02');
}

/**
 * A thread's unread notification counts, defensively read. A server/SDK that
 * doesn't expose per-thread counts (older homeserver, missing API) must yield a
 * read state rather than throw.
 */
export function threadUnread(
  room: Room,
  threadId: string,
): { count: number; highlight: boolean } {
  try {
    const total = room.getThreadUnreadNotificationCount(
      threadId,
      NotificationCountType.Total,
    );
    const highlight = room.getThreadUnreadNotificationCount(
      threadId,
      NotificationCountType.Highlight,
    );
    return { count: total, highlight: highlight > 0 };
  } catch {
    return { count: 0, highlight: false };
  }
}

/** Distinct senders of a thread's loaded events (root + replies), capped. */
export function participantsOf(
  room: Room,
  thread: Thread,
): ThreadParticipant[] {
  const participants: ThreadParticipant[] = [];
  const seen = new Set<string>();
  const events = [
    ...(thread.rootEvent ? [thread.rootEvent] : []),
    // Not what the SDK lists here but keeps in the room, as the thread panel leaves it out.
    ...thread.events.filter(
      (event) => !room.eventShouldLiveIn(event).shouldLiveInRoom,
    ),
  ];
  for (const event of events) {
    const id = event.getSender();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const member = room.getMember(id);
    const name = member?.name ?? id;
    participants.push({
      id,
      name,
      initial: initialOf(name),
      avatarMxc: member?.getMxcAvatarUrl() ?? null,
    });
    if (participants.length >= MAX_PARTICIPANTS) {
      break;
    }
  }
  return participants;
}

/**
 * A thread's summary for the timeline indicator and the threads list: its root and latest
 * reply previews, reply count, participants and unread counts.
 */
export function summaryFor(
  client: MatrixClient,
  room: Room,
  thread: Thread,
  unencryptedShield: (
    event: MatrixEvent,
    subject?: MatrixEvent,
  ) => MessageShield | null,
  spoiler?: SpoilerLabel,
): ThreadSummary {
  // No row shows a state event's text, so neither preview may.
  const root = thread.rootEvent?.isState() ? null : (thread.rootEvent ?? null);
  const rootTs = root?.getTs() ?? 0;
  let rootPreview: string | null = null;
  let rootSenderName: string | null = null;
  let rootShield: MessageShield | null = null;
  if (root) {
    // Each preview's shield marks unencrypted text, so the text itself stays readable.
    rootPreview = messagePreview(root, shownContent(root), spoiler);
    rootShield = unencryptedShield(root, shownSubject(root));
    const sender = root.getSender() ?? '';
    rootSenderName = room.getMember(sender)?.name ?? sender;
  }

  const latest = thread.replyToEvent;
  let latestReplyTs: number | null = null;
  let latestReplyPreview: string | null = null;
  let latestReplySenderName: string | null = null;
  let latestReplyShield: MessageShield | null = null;
  // Only treat it as a "latest reply" when it isn't the root itself (the SDK
  // falls back to the root when every reply is redacted).
  if (latest && !latest.isState() && latest.getId() !== thread.id) {
    latestReplyTs = latest.getTs();
    latestReplyPreview = messagePreview(latest, shownContent(latest), spoiler);
    latestReplyShield = unencryptedShield(latest, shownSubject(latest));
    const sender = latest.getSender() ?? '';
    latestReplySenderName = room.getMember(sender)?.name ?? sender;
  }

  const unread = threadUnread(room, thread.id);
  return {
    rootEventId: thread.id,
    rootPreview,
    rootSenderName,
    rootShield,
    replyCount: thread.length,
    latestReplyTs,
    latestActivityTs: latestReplyTs ?? rootTs,
    latestReplyPreview,
    latestReplySenderName,
    latestReplyShield,
    participants: participantsOf(room, thread),
    unreadCount: unread.count,
    highlight: unread.highlight,
  };
}
