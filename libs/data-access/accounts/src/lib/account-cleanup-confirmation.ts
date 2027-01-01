/** Deliberately distinct from the narrower encryption-reset confirmation word. */
export const CLEAR_DATA_CONFIRMATION_WORD = 'RESET TRINITY CHAT';

/** What the type-to-confirm gate decided. */
export type ClearDataIntent = 'confirmed' | 'cancelled' | 'mistyped';

export function classifyClearDataIntent(typed: string | null): ClearDataIntent {
  if (typed === null) return 'cancelled';
  return typed.trim().toUpperCase() === CLEAR_DATA_CONFIRMATION_WORD
    ? 'confirmed'
    : 'mistyped';
}
