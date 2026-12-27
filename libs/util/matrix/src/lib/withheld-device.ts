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

/**
 * Whether a person stopped counting as verified only because this Account reset its own
 * identity: theirs is still the one seen before, and this device verified the Account's new
 * one, which a homeserver can't do. Anything less counts as a changed identity.
 */
export async function lostVerificationToOwnReset(
  crypto: Pick<CryptoApi, 'isCrossSigningReady'>,
  person: Pick<
    UserVerificationStatus,
    'isCrossSigningVerified' | 'wasCrossSigningVerified' | 'needsUserApproval'
  >,
): Promise<boolean> {
  return (
    !person.isCrossSigningVerified() &&
    person.wasCrossSigningVerified() &&
    !person.needsUserApproval &&
    (await crypto.isCrossSigningReady().catch(() => false))
  );
}
