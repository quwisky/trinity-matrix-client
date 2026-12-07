import { SecureStorageUnavailableError } from '@trinity/platform-native';
import { firstValueFrom, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { setup } from './matrix-account-runtime.spec-harness';

describe('restoring an account whose stored session cannot be read', () => {
  // A locked keychain: retry once it is unlocked, and say so.
  it('reports a keychain that cannot be read right now as secure storage unavailable', async () => {
    const test = setup();
    vi.mocked(test.storage.load).mockReturnValue(
      throwError(() => new SecureStorageUnavailableError()),
    );

    await expect(
      firstValueFrom(test.adapter.restoreAccount('@a:hs', 'active')),
    ).resolves.toEqual({
      kind: 'failed',
      failure: 'secure-storage-unavailable',
    });
  });

  it('keeps any other read failure as local state that could not be read', async () => {
    const test = setup();
    vi.mocked(test.storage.load).mockReturnValue(
      throwError(() => new Error('malformed registry')),
    );

    await expect(
      firstValueFrom(test.adapter.restoreAccount('@a:hs', 'active')),
    ).resolves.toEqual({ kind: 'failed', failure: 'corrupt-local-state' });
  });
});
