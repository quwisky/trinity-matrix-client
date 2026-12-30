import { describe, expect, it } from 'vitest';
import { CONFIG_EXPORT_VERSION } from './config-entry';
import {
  CONFIG_EXCLUSION_NOTES,
  CONFIG_KEY_LEDGER,
  exportedKeysFor,
} from './config-schema';

describe('config key ledger', () => {
  it('classifies each key exactly once', () => {
    const keys = CONFIG_KEY_LEDGER.map((record) => record.key);

    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives every key it keeps out a reason someone can read', () => {
    for (const record of CONFIG_KEY_LEDGER) {
      if (record.disposition === 'exported') {
        continue;
      }
      // A reason is what makes the exclusion reviewable — an empty one would type-check
      // and tell the next person nothing about why the key is not in their export.
      expect(record.reason.length, record.key).toBeGreaterThan(40);
    }
  });

  it('keeps the four settled exclusions out, whatever else changes', () => {
    const dispositions = new Map(
      CONFIG_KEY_LEDGER.map((record) => [record.key, record.disposition]),
    );

    expect(dispositions.get('trinity.composer.drafts')).toBe('excluded');
    expect(dispositions.get('trinity.push.applied-app-id')).toBe('excluded');
    expect(dispositions.get('trinity.accounts.mixed')).toBe('excluded');
    expect(dispositions.get('trinity.spaces.order.default.')).toBe('excluded');
    expect(dispositions.get('trinity.spaces.order.overrides.')).toBe(
      'excluded',
    );
  });

  it('has data-access/room-library export only the space rail choice', () => {
    // Its other keys are per-account and user-id-suffixed, so the lib registers no entries
    // for them. If that changes, the entries and this expectation move together.
    expect(exportedKeysFor('data-access/room-library')).toEqual([
      'trinity.rail.unread-chats',
    ]);
  });

  it('names each owning lib for the keys it exports', () => {
    expect(exportedKeysFor('application/appearance')).toEqual([
      'trinity.appearance.mode',
      'trinity.appearance.theme',
      'trinity.appearance.text-size',
      'trinity.appearance.density',
      'trinity.appearance.room-list',
      'trinity.appearance.true-black',
    ]);
    expect(exportedKeysFor('data-access/timeline')).toEqual([
      'trinity.appearance.code-size',
      'trinity.appearance.code-line-presentation',
      'trinity.timeline.avatar-presence',
      'trinity.timeline.message-width',
    ]);
    expect(exportedKeysFor('data-access/gif')).toEqual(['trinity.gif.config']);
    expect(exportedKeysFor('data-access/notifications')).toEqual([]);
    // The KEYS, not a count. A bare length is a merge hazard: two branches that each add
    // one key each bump it by one, the merge is clean because they touched the same line
    // identically, and the suite then fails with an opaque off-by-one that points at
    // neither change. A list conflicts visibly and resolves additively — which is what
    // happened when this phase's density preference met the composer's selection toggle.
    expect([...exportedKeysFor('platform-native')].sort()).toEqual([
      'trinity.flags.defer-media-while-scrolling',
      'trinity.flags.fling-placeholders',
      'trinity.flags.rich-text-composer',
      'trinity.flags.server-admin',
      'trinity.flags.sliding-sync',
      'trinity.format.date',
      'trinity.format.time',
      'trinity.message-swipe',
      'trinity.privacy.keep-photo-metadata',
      'trinity.privacy.link-previews',
      'trinity.privacy.link-previews-encrypted',
      'trinity.privacy.save-captures-to-gallery',
      'trinity.privacy.send-read-receipts',
      'trinity.shell.right-panel-width',
      'trinity.shell.sidebar-width',
      'trinity.shortcuts.overrides',
      'trinity.timeline.show-membership',
      'trinity.timeline.show-profile',
      'trinity.timeline.show-room-changes',
    ]);
  });

  it('tells the user what the export leaves out, starting with their accounts', () => {
    // Decision 2: the section's copy must say this is a preferences transfer, not a
    // sign-in transfer. These notes name that copy; the Advanced spec reads its English.
    expect(CONFIG_EXCLUSION_NOTES.length).toBeGreaterThanOrEqual(4);
    expect(CONFIG_EXCLUSION_NOTES[0]?.reasonKey).toBe(
      'settings.advanced.leavesOut.accounts.reason',
    );
  });

  it('versions the retired push gateway override as format 4', () => {
    expect(CONFIG_EXPORT_VERSION).toBe(4);
  });
});
