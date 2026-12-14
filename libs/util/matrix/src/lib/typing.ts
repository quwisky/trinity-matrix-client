/**
 * How long the server keeps us marked as typing after a `sendTyping(true)`, in milliseconds.
 * Refreshed while the user types (at most every {@link TYPING_REFRESH_MS}); the server
 * clears it once it lapses, so a missed stop still clears.
 */
export const TYPING_TIMEOUT_MS = 8000;

/**
 * Minimum gap between `sendTyping(true)` refreshes; kept below {@link TYPING_TIMEOUT_MS} so
 * the flag never lapses mid-compose.
 */
export const TYPING_REFRESH_MS = 5000;
