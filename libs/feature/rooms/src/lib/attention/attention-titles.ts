import type {
  AttentionItem,
  SlotForecast,
} from '@trinity/application/workspace';

export function encryptionTitleKey(prompt: SlotForecast): string {
  switch (prompt) {
    case 'setup-elsewhere':
      return 'rooms.attention.encryption.setupElsewhere';
    case 'needs-recovery':
      return 'rooms.attention.encryption.needsRecovery';
    case 'needs-verification':
      return 'rooms.attention.encryption.unverified';
    case 'needs-setup':
      return 'rooms.attention.encryption.needsSetup';
  }
}

/** The card title of an item, in the `rooms` scope. */
export function attentionTitleKey(item: AttentionItem): string {
  switch (item.kind) {
    case 'encryption':
      return encryptionTitleKey(item.prompt);
    case 'sign-in-again':
      return 'rooms.attention.signInAgain';
    case 'sliding-sync-lost':
      return 'rooms.attention.slidingSyncLost';
    case 'account-suspended':
      return 'rooms.attention.accountSuspended';
    case 'limited':
      return 'rooms.attention.limited';
  }
}
