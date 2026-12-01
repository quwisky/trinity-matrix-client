import { describe, expect, it } from 'vitest';
import { SEARCH_MEMORY_PREFERENCE } from './search-memory.preference';

describe('SEARCH_MEMORY_PREFERENCE', () => {
  it('is a privacy select after the link previews, kept on this device only', () => {
    expect(SEARCH_MEMORY_PREFERENCE).toMatchObject({
      id: 'conversations.privacy.search-memory',
      section: 'privacy',
      order: 35,
      scope: 'installation',
      defaultValue: 'room-open',
      persistence: { key: 'trinity.privacy.search-memory' },
      editor: {
        kind: 'select',
        label: 'Keep searched messages in memory',
        description:
          'Searching older messages in an encrypted room reads and decrypts them. This sets how long that text stays in memory. It is never saved to disk.',
        testId: 'privacy-search-memory',
        options: [
          { value: 'room-open', label: 'While the room is open' },
          { value: 'session', label: 'Until I sign out or close Trinity' },
        ],
      },
    });
  });

  it('accepts the two modes and rejects anything else', () => {
    expect(SEARCH_MEMORY_PREFERENCE.validate('session')).toEqual({
      kind: 'accepted',
      value: 'session',
    });
    expect(SEARCH_MEMORY_PREFERENCE.validate('forever').kind).toBe('rejected');
    expect(
      SEARCH_MEMORY_PREFERENCE.persistence.migration.migrate({
        version: 1,
        value: 42,
      }).kind,
    ).toBe('rejected');
  });
});
