/** Key of the composer notice shown when the user may not send messages in the room. */
export const POST_UNAVAILABLE_KEY = 'composer.editor.postUnavailable';
/** Key of the composer notice shown while the room's account is suspended. */
export const ACCOUNT_SUSPENDED_KEY = 'composer.editor.accountSuspended';

/** The composer notice for a room of `accountId`, or null when it can post. */
export function postUnavailableKey(
  suspendedAccounts: readonly string[],
  accountId: string | null,
  canSendMessages: boolean,
): string | null {
  if (accountId && suspendedAccounts.includes(accountId)) {
    return ACCOUNT_SUSPENDED_KEY;
  }
  return canSendMessages ? null : POST_UNAVAILABLE_KEY;
}
