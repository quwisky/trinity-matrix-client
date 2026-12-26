import type { CryptoApi } from 'matrix-js-sdk/lib/crypto-api';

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
