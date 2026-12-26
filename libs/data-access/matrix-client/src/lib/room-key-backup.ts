import type { CryptoApi } from 'matrix-js-sdk/lib/crypto-api';

/** The key count of matrix-js-sdk's crypto backend, which `CryptoApi` leaves out. */
type RoomKeyCountingCrypto = CryptoApi & {
  getOlmMachineOrThrow(): {
    roomKeyCounts(): Promise<{
      readonly total: number;
      readonly backedUp: number;
    }>;
  };
};

/**
 * Whether the crypto store holds room keys the active key backup does not have yet. Read from
 * the store: the SDK's `KeyBackupSessionsRemaining` event says nothing when a new key arrives
 * or while uploads fail.
 *
 * shortcut: reaches the SDK's private `getOlmMachineOrThrow`; the spec drives the real backend,
 * so an SDK update that renames it fails there.
 */
export async function holdsUnsavedRoomKeys(
  crypto: CryptoApi,
): Promise<boolean> {
  const machine = (crypto as RoomKeyCountingCrypto).getOlmMachineOrThrow();
  const { total, backedUp } = await machine.roomKeyCounts();
  return total > backedUp;
}
