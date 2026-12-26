import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
} from 'matrix-js-sdk/lib/crypto-api';

/**
 * Whether a notification may show the text of `event`, an encrypted one. The conversation marks a
 * message whose sender is in doubt; a notification has no room for a mark, so it shows no text.
 *
 * A device its owner never signed is no doubt when the owner has no cross-signing identity to sign
 * it with. Throws when crypto cannot answer.
 */
export async function textIsAuthentic(
  client: MatrixClient,
  event: MatrixEvent,
): Promise<boolean> {
  const crypto = client.getCrypto();
  const info = await crypto?.getEncryptionInfoForEvent(event);
  if (!crypto || !info) return false;
  if (info.shieldColour === EventShieldColour.NONE) return true;
  const sender = event.getSender();
  return (
    info.shieldReason === EventShieldReason.UNSIGNED_DEVICE &&
    sender !== undefined &&
    !(await crypto.userHasCrossSigningKeys(sender))
  );
}
