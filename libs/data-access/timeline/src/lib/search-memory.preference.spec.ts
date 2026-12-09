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
        labelKey:
          'settings.preference.conversations.privacy.search-memory.label',
        descriptionKey:
          'settings.preference.conversations.privacy.search-memory.description',
        testId: 'privacy-search-memory',
        options: [
          {
            value: 'room-open',
            labelKey:
              'settings.preference.conversations.privacy.search-memory.option.room-open',
          },
          {
            value: 'session',
            labelKey:
              'settings.preference.conversations.privacy.search-memory.option.session',
          },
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
