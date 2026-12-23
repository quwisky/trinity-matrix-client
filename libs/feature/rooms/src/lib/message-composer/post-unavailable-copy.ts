/** Key of the composer notice shown when the user may not send messages in the room. */
export const POST_UNAVAILABLE_KEY = 'composer.editor.postUnavailable';
/** Key of the composer notice shown while the room's account is suspended. */
export const ACCOUNT_SUSPENDED_KEY = 'composer.editor.accountSuspended';

/** Key of the composer notice shown while the room's account is locked. */
export const ACCOUNT_LOCKED_KEY = 'composer.editor.accountLocked';

/** The composer notice for a room of `accountId`, or null when it can post. */
export function postUnavailableKey(
  standing: {
    readonly locked: readonly string[];
    readonly suspended: readonly string[];
  },
  accountId: string | null,
  canSendMessages: boolean,
): string | null {
  // A locked account's rooms stay listed while another account is the one in view.
  if (accountId && standing.locked.includes(accountId)) {
    return ACCOUNT_LOCKED_KEY;
  }
  if (accountId && standing.suspended.includes(accountId)) {
    return ACCOUNT_SUSPENDED_KEY;
  }
  return canSendMessages ? null : POST_UNAVAILABLE_KEY;
}
