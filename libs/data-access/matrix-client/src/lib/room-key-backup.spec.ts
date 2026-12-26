import { RustCrypto } from 'matrix-js-sdk/lib/rust-crypto/rust-crypto';
import { describe, expect, it } from 'vitest';
import { holdsUnsavedRoomKeys } from './room-key-backup';

describe('holdsUnsavedRoomKeys', () => {
  /** The SDK's own crypto backend over a machine that reports these counts. */
  function cryptoHolding(counts: { total: number; backedUp: number }) {
    const crypto: RustCrypto = Object.assign(
      Object.create(RustCrypto.prototype),
      {
        olmMachine: { roomKeyCounts: () => Promise.resolve(counts) },
        stopped: false,
      },
    );
    return crypto;
  }

  it('tells a store with keys still to upload from one that is backed up', async () => {
    expect(
      await holdsUnsavedRoomKeys(cryptoHolding({ total: 5, backedUp: 5 })),
    ).toBe(false);
    expect(
      await holdsUnsavedRoomKeys(cryptoHolding({ total: 8, backedUp: 5 })),
    ).toBe(true);
  });
});
