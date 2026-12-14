import { describe, expect, it } from 'vitest';
import { TYPING_REFRESH_MS, TYPING_TIMEOUT_MS } from './typing';

describe('typing timings', () => {
  it('keeps the refresh interval below the server timeout', () => {
    // Refreshing after the flag lapses would let the indicator flicker off mid-compose.
    expect(TYPING_REFRESH_MS).toBeLessThan(TYPING_TIMEOUT_MS);
  });
});
