import type {
  CryptoApi,
  UserVerificationStatus,
} from 'matrix-js-sdk/lib/crypto-api';

/**
 * Whether message and call keys are kept from a device: this Account verified the person (or
 * the person is this Account, verified here) and the identity it verified never signed the
 * device. A homeserver can add such a device by itself, or replace the whole identity, so a
 * replaced one signs for nobody. A device the SDK does not know is withheld too.
 */
export async function isWithheldDevice(
  crypto: Pick<
    CryptoApi,
    'getDeviceVerificationStatus' | 'getUserVerificationStatus'
  >,
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const person = await crypto.getUserVerificationStatus(userId);
  if (!person.isCrossSigningVerified()) return person.wasCrossSigningVerified();
  const device = await crypto.getDeviceVerificationStatus(userId, deviceId);
  return !device?.signedByOwner;
}

/** By user id, the master key each person was verified with when the Account's identity was reset. */
export type KeysAtOwnReset = Readonly<Record<string, string>>;

const heldKeys = new WeakMap<object, Promise<KeysAtOwnReset>>();

/** Hands {@link lostVerificationToOwnReset} what Trust remembered for the Account of `crypto`. */
export function holdKeysAtOwnReset(
  crypto: object,
  keys: Promise<KeysAtOwnReset>,
): void {
  heldKeys.set(crypto, keys);
}

export function keysAtOwnReset(
  crypto: object,
): Promise<KeysAtOwnReset> | undefined {
  return heldKeys.get(crypto);
}

/** The public master key this device has stored for a person, or null without one. */
export async function masterKeyOf(
  crypto: Pick<CryptoApi, 'getUserCrossSigningKeys'>,
  userId: string,
): Promise<string | null> {
  const keys = await crypto.getUserCrossSigningKeys(userId);
  return Object.values(keys?.master_key?.keys ?? {})[0] ?? null;
}

/**
 * Whether a person's verification ended with a reset of the Account's own identity made in
 * this app: their master key is the one they were verified with then. Without a remembered
 * key, or with another key now, this is false and they count as changed.
 */
export async function lostVerificationToOwnReset(
  crypto: Pick<CryptoApi, 'getUserCrossSigningKeys'>,
  userId: string,
  person: Pick<
    UserVerificationStatus,
    'isCrossSigningVerified' | 'wasCrossSigningVerified'
  >,
): Promise<boolean> {
  if (person.isCrossSigningVerified() || !person.wasCrossSigningVerified()) {
    return false;
  }
  const verifiedKey = (await heldKeys.get(crypto))?.[userId];
  return !!verifiedKey && verifiedKey === (await masterKeyOf(crypto, userId));
}
