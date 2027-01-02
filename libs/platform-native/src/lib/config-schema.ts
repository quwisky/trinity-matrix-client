/** Which library owns a stored key. */
export type ConfigOwner =
  | 'application/appearance'
  | 'data-access/timeline'
  | 'platform-native'
  | 'data-access/gif'
  | 'data-access/whats-new'
  | 'data-access/notifications'
  | 'data-access/room-library'
  | 'data-access/app-lock'
  | 'data-access/trust'
  | 'data-access/identity'
  | 'runtime/projection'
  | 'runtime/i18n'
  | 'feature/settings';

/**
 * What the config export does with one stored key.
 *
 * `exported` — it appears in the document. `excluded` — it is a real stored preference kept
 * out on purpose. `internal` — it is not a stored preference at all.
 */
export type ConfigKeyRecord =
  | {
      readonly disposition: 'exported';
      readonly key: string;
      readonly owner: ConfigOwner;
    }
  | {
      readonly disposition: 'excluded' | 'internal';
      readonly key: string;
      readonly owner: ConfigOwner;
      readonly reason: string;
    };

/**
 * Every `trinity.*` key the workspace stores, and what the export does with it.
 *
 * `scripts/config-schema-drift.spec.mjs` fails when a `trinity.*` literal in shipped source
 * is missing here, or a key listed here no longer exists. Other stores are excluded
 * wholesale; see {@link CONFIG_EXCLUSION_NOTES}.
 */
export const CONFIG_KEY_LEDGER: readonly ConfigKeyRecord[] = [
  // — application/appearance —
  {
    disposition: 'exported',
    key: 'trinity.appearance.mode',
    owner: 'application/appearance',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.theme',
    owner: 'application/appearance',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.text-size',
    owner: 'application/appearance',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.density',
    owner: 'application/appearance',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.room-list',
    owner: 'application/appearance',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.true-black',
    owner: 'application/appearance',
  },

  // — data-access/timeline —
  {
    disposition: 'exported',
    key: 'trinity.appearance.code-size',
    owner: 'data-access/timeline',
  },
  {
    disposition: 'exported',
    key: 'trinity.appearance.code-line-presentation',
    owner: 'data-access/timeline',
  },
  {
    disposition: 'exported',
    key: 'trinity.timeline.avatar-presence',
    owner: 'data-access/timeline',
  },
  {
    disposition: 'exported',
    key: 'trinity.timeline.message-width',
    owner: 'data-access/timeline',
  },
  {
    disposition: 'excluded',
    key: 'trinity.composer.expression-tab',
    owner: 'data-access/timeline',
    reason:
      'The expression panel tab this device used last. It records how one device was ' +
      'used, not a setting, so another device must not inherit it.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.emoji.skin-tone',
    owner: 'data-access/timeline',
    reason:
      'The emoji skin tone chosen in the picker on this device. It is remembered per ' +
      'device, so an imported config must not change it on another one.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.privacy.search-memory',
    owner: 'data-access/timeline',
    reason:
      'How long this device keeps decrypted search text in memory. A device-local ' +
      'privacy choice: an imported config must not lengthen it on another device.',
  },

  // — read-only Appearance predecessor keys —
  {
    disposition: 'excluded',
    key: 'trinity.theme',
    owner: 'application/appearance',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.palette',
    owner: 'application/appearance',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.text-scale',
    owner: 'application/appearance',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.density',
    owner: 'application/appearance',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.code-scale',
    owner: 'data-access/timeline',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.code-lines',
    owner: 'data-access/timeline',
    reason:
      'Read-only Appearance migration predecessor; portable export uses the current descriptor key.',
  },

  // — shell-layout.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.shell.sidebar-width',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.shell.right-panel-width',
    owner: 'platform-native',
  },

  // — privacy-settings.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.privacy.send-read-receipts',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.privacy.link-previews',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.privacy.link-previews-encrypted',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.privacy.save-captures-to-gallery',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.privacy.keep-photo-metadata',
    owner: 'platform-native',
  },

  // — system-line-settings.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.timeline.show-membership',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.timeline.show-profile',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.timeline.show-room-changes',
    owner: 'platform-native',
  },

  // — date-time-format.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.format.time',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.format.date',
    owner: 'platform-native',
  },

  // — message-gesture-settings.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.message-swipe',
    owner: 'platform-native',
  },

  // — feature-flags.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.flags.defer-media-while-scrolling',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.flags.fling-placeholders',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.flags.sliding-sync',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.flags.rich-text-composer',
    owner: 'platform-native',
  },
  {
    disposition: 'exported',
    key: 'trinity.flags.server-admin',
    owner: 'platform-native',
  },

  // — shortcuts/keyboard-shortcuts.service.ts —
  {
    disposition: 'exported',
    key: 'trinity.shortcuts.overrides',
    owner: 'platform-native',
  },

  // — data-access/whats-new —
  {
    disposition: 'excluded',
    key: 'trinity.whats-new.last-seen-version',
    owner: 'data-access/whats-new',
    reason:
      'The app version this device last opened. It records how one device was used, ' +
      'not a setting, so another device must not inherit it.',
  },

  // — data-access/gif —
  {
    disposition: 'exported',
    key: 'trinity.gif.config',
    owner: 'data-access/gif',
  },
  {
    disposition: 'excluded',
    key: 'trinity.gif.recent',
    owner: 'data-access/gif',
    reason:
      'The GIFs last sent from this device. It records how one device was used, not a ' +
      'setting, so another device must not inherit it.',
  },

  // — data-access/notifications —
  {
    disposition: 'excluded',
    key: 'trinity.push.gateway',
    owner: 'data-access/notifications',
    reason:
      'Retired: the device override of the push gateway from before the gateway became ' +
      'build configuration. RetiredPushGatewayCleanup deletes it at startup; nothing reads it.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.push.applied-app-id',
    owner: 'data-access/notifications',
    reason:
      'Retired: the ledger of the push app id the retired gateway setting registered. ' +
      'RetiredPushGatewayCleanup deletes it at startup; nothing reads it.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.web-push.pushkey',
    owner: 'data-access/notifications',
    reason:
      "The key of this browser's Web Push subscription, present while Web Push is on. " +
      'It belongs to one browser profile and means nothing on another device.',
  },

  // — platform-native, excluded and internal —
  {
    disposition: 'excluded',
    key: 'trinity.composer.drafts',
    owner: 'platform-native',
    reason:
      'Unsent message text, not configuration. It must not appear in a document someone ' +
      'pastes into a support thread, and Reset must never destroy it.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.secure-storage.unprotected',
    owner: 'platform-native',
    reason:
      'Whether this device’s person agreed to, or was told about, secrets stored without ' +
      'a keyring. It describes this device only; importing it elsewhere would skip that ' +
      'question there.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.share-target.text',
    owner: 'platform-native',
    reason:
      'Text shared to the installed web app, kept in session storage until the rooms page ' +
      'asks where it goes. It is one pending action, not a preference.',
  },
  {
    disposition: 'internal',
    key: 'trinity.host.handled-links',
    owner: 'platform-native',
    reason:
      'Hashes of the links this run of the app already opened, kept in session storage so a ' +
      'reload does not open one again.',
  },
  {
    disposition: 'internal',
    key: 'trinity.message.private',
    owner: 'platform-native',
    reason:
      'Not a stored key at all: the iOS notification category for App lock’s "Hide on the ' +
      'lock screen", registered by AppDelegate with the placeholder "New message".',
  },

  // — data-access/room-library, excluded —
  {
    disposition: 'excluded',
    key: 'trinity.accounts.mixed',
    owner: 'data-access/room-library',
    reason:
      'A set of signed-in user ids. It cannot transfer — on a device signed into different ' +
      'accounts every id in it is inert — and it puts the same user-id material into a ' +
      'shareable document that excluding `matrix.accounts` was meant to keep out. The mix ' +
      'rebuilds itself as accounts are added.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.spaces.order.default.',
    owner: 'data-access/room-library',
    reason:
      'Per-account: the key is suffixed with a user id, so a portable document would carry ' +
      'an ordering addressed to an account the importing device may not have. Same user-id ' +
      'disclosure as `trinity.accounts.mixed`.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.spaces.order.overrides.',
    owner: 'data-access/room-library',
    reason:
      'Per-account like its sibling, and keyed by space room id on top — an override names ' +
      'spaces the importing account may not have joined.',
  },

  // — data-access/room-library, exported —
  {
    disposition: 'exported',
    key: 'trinity.rail.unread-chats',
    owner: 'data-access/room-library',
  },

  // — runtime/i18n —
  {
    disposition: 'excluded',
    key: 'trinity.language',
    owner: 'runtime/i18n',
    reason:
      'Not in the config document yet: the language control stays hidden while only one ' +
      'language ships. Add a config entry when a second language ships.',
  },

  // — platform-native, retired —
  {
    disposition: 'excluded',
    key: 'trinity.diagnostics.keep-log',
    owner: 'platform-native',
    reason:
      'Retired: the Keep a diagnostic log choice, from before the on-device log was removed. ' +
      'RetiredDiagnosticLogCleanup deletes it at startup; nothing reads it.',
  },

  // — data-access/notifications —
  {
    disposition: 'excluded',
    key: 'trinity.inbox.show',
    owner: 'data-access/notifications',
    reason:
      "A per-installation privacy choice. An imported document can't ask first, and turning a " +
      'switch off deletes history.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.inbox.keep-record',
    owner: 'data-access/notifications',
    reason:
      "A per-installation privacy choice. An imported document can't ask first, and turning a " +
      'switch off deletes history.',
  },

  // — data-access/app-lock —
  {
    disposition: 'excluded',
    key: 'trinity.app-lock.enabled',
    owner: 'data-access/app-lock',
    reason:
      'A per-device privacy choice; an imported document must not turn a lock on or off ' +
      'on another device, which may not even have the PIN it would need.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.app-lock.lock-after',
    owner: 'data-access/app-lock',
    reason:
      'A per-device privacy choice that only means something while that device has App ' +
      'lock on; it stays with the device like the lock itself.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.app-lock.notification-text',
    owner: 'data-access/app-lock',
    reason:
      'A per-device privacy choice nested under App lock; it means nothing on a device ' +
      'without the lock, and the native push renderers read their own mirror of it.',
  },

  // — data-access/trust —
  {
    disposition: 'excluded',
    key: 'trinity.trust.device-confirmation',
    owner: 'data-access/trust',
    reason:
      'Per-device record of a new sign-in that still has to be verified. Importing it ' +
      'elsewhere would hold another device at the new-device check, and dropping it ' +
      'would let this one skip the check.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.trust.slot-forecast',
    owner: 'data-access/trust',
    reason:
      'Per-device memory of which encryption prompt this device last needed, used only to ' +
      'reserve the banner space at start-up. Another device has its own trust state.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.trust.rehydration-unfinished',
    owner: 'data-access/trust',
    reason:
      'Whether this device has still to fetch the message keys queued while the account had ' +
      'no device. It describes this device only.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.trust.dehydration-key-owed',
    owner: 'data-access/trust',
    reason:
      'Whether this device has still to store a new key for the device that receives message ' +
      'keys while the account is signed out. It describes this device only.',
  },
  {
    disposition: 'excluded',
    key: 'trinity.trust.keys-at-own-reset',
    owner: 'data-access/trust',
    reason:
      'Whom the account had verified, and with which key, when its identity was reset on ' +
      'this device. A config file must not change what a verification notice says.',
  },

  // — data-access/identity —
  {
    disposition: 'excluded',
    key: 'trinity.identity.own-presence',
    owner: 'data-access/identity',
    reason:
      'The presence this device restores for an account when it signs in again. Each ' +
      'device keeps its own choice.',
  },

  // — runtime/projection —
  {
    disposition: 'excluded',
    key: 'trinity.debug.projections',
    owner: 'runtime/projection',
    reason:
      'Development-only opt-in flag for the projection trace; never read in production builds ' +
      'and not a user preference.',
  },

  // — feature/settings —
  {
    disposition: 'internal',
    key: 'trinity.notification-sound',
    owner: 'feature/settings',
    reason:
      'Not a stored key at all: a map key standing for the sound switch inside the ' +
      'notifications page optimistic-state map. The preference itself lives in Matrix ' +
      'account data (`dev.trinityproject.trinity.notification_sound`), which is out of scope.',
  },
];

/**
 * The stores the export never touches, and why, as `settings` scope messages that the
 * Advanced section shows. This library never translates; it only names the messages.
 */
export const CONFIG_EXCLUSION_NOTES: readonly {
  readonly whatKey: string;
  readonly reasonKey: string;
}[] = [
  {
    whatKey: 'settings.advanced.leavesOut.accounts.what',
    reasonKey: 'settings.advanced.leavesOut.accounts.reason',
  },
  {
    whatKey: 'settings.advanced.leavesOut.secrets.what',
    reasonKey: 'settings.advanced.leavesOut.secrets.reason',
  },
  {
    whatKey: 'settings.advanced.leavesOut.drafts.what',
    reasonKey: 'settings.advanced.leavesOut.drafts.reason',
  },
  {
    whatKey: 'settings.advanced.leavesOut.accountData.what',
    reasonKey: 'settings.advanced.leavesOut.accountData.reason',
  },
  {
    whatKey: 'settings.advanced.leavesOut.signIn.what',
    reasonKey: 'settings.advanced.leavesOut.signIn.reason',
  },
];

/**
 * The keys one library is expected to contribute entries for. Exported for the other
 * libs' config-entries specs, which Nx boundaries route through `@trinity/platform-native`.
 */
export function exportedKeysFor(owner: ConfigOwner): readonly string[] {
  const keys: string[] = [];
  for (const record of CONFIG_KEY_LEDGER) {
    if (record.disposition === 'exported' && record.owner === owner) {
      keys.push(record.key);
    }
  }
  return keys;
}
