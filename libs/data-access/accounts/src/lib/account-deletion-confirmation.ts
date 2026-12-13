/** The word typed to confirm an account deletion; matched like the other reset gates. */
export const ACCOUNT_DELETION_CONFIRMATION_WORD = 'DELETE';

/** What the type-to-confirm gate decided. */
export type AccountDeletionIntent = 'confirmed' | 'mistyped';

export function classifyAccountDeletionIntent(
  typed: string,
): AccountDeletionIntent {
  return typed.trim().toUpperCase() === ACCOUNT_DELETION_CONFIRMATION_WORD
    ? 'confirmed'
    : 'mistyped';
}
