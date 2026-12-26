import type { ConversationKey } from './conversation-messages';

/**
 * The per-device draft key of a room's main composer: Account and Room, so two accounts in one
 * room keep separate drafts. The thread composer uses {@link threadDraftKey}.
 */
export function conversationDraftKey(key: ConversationKey): string {
  return `conversation:${JSON.stringify([key.accountId, key.roomId])}`;
}

/**
 * The per-device draft key of a thread's composer: Account and thread root event id. The thread
 * view and a session handover's unsent replies both build it here, so the reply lands in the
 * draft the thread composer reads. An older build used the root event id alone, as does a
 * thread shown while no Account is active.
 */
export function threadDraftKey(
  accountId: string | null,
  rootEventId: string,
): string {
  return accountId
    ? `thread:${JSON.stringify([accountId, rootEventId])}`
    : rootEventId;
}
