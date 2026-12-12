import type { RoomsTranslate } from '../shared/rooms-translator';
import type { IdentityChange } from './room-identity-changes.service';

/** What changed, as a short status for a list row or the member card. */
export function identityChangeStatus(
  trust: IdentityChange['trust'],
  translate: RoomsTranslate,
): string {
  return trust === 'identity-changed'
    ? translate('roomSettings.identity.statusChanged')
    : translate('roomSettings.identity.statusVerifiedChanged');
}

/** One person's change, as the banner's sentence. */
export function identityChangeSentence(
  change: IdentityChange,
  translate: RoomsTranslate,
): string {
  return change.trust === 'identity-changed'
    ? translate('roomSettings.identity.changed', { name: change.name })
    : translate('roomSettings.identity.verifiedChanged', {
        name: change.name,
      });
}
