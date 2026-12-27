import type { RoomsTranslate } from '../shared/rooms-translator';
import type { IdentityChange } from './room-identity-changes.service';

const STATUS = {
  'identity-changed': 'roomSettings.identity.statusChanged',
  'verified-identity-changed': 'roomSettings.identity.statusVerifiedChanged',
  'needs-reverification': 'roomSettings.identity.statusVerifyAgain',
} as const;

const SENTENCE = {
  'identity-changed': 'roomSettings.identity.changed',
  'verified-identity-changed': 'roomSettings.identity.verifiedChanged',
  'needs-reverification': 'roomSettings.identity.needsVerifyAgain',
} as const;

/** What changed, as a short status for a list row. */
export function identityChangeStatus(
  trust: IdentityChange['trust'],
  translate: RoomsTranslate,
): string {
  return translate(STATUS[trust]);
}

/** One person's change, as the banner's sentence. */
export function identityChangeSentence(
  change: IdentityChange,
  translate: RoomsTranslate,
): string {
  return translate(SENTENCE[change.trust], { name: change.name });
}

/** Whether somebody's identity changed, not only their verification ended. */
export function anyIdentityChanged(
  changes: readonly IdentityChange[],
): boolean {
  return changes.some(({ trust }) => trust !== 'needs-reverification');
}

/** Several people's changes, as the banner's sentence. A real change is never left out of it. */
export function identityChangesSentence(
  changes: readonly IdentityChange[],
  translate: RoomsTranslate,
): string {
  const changed = changes.filter(
    ({ trust }) => trust !== 'needs-reverification',
  );
  if (changed.length === 0) {
    return translate('roomSettings.identity.peopleVerifyAgain', {
      count: changes.length,
    });
  }
  return translate(
    changes.some(({ trust }) => trust !== 'identity-changed')
      ? 'roomSettings.identity.peopleChangedStopped'
      : 'roomSettings.identity.peopleChanged',
    { count: changed.length },
  );
}
