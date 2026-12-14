import { isMobileOs } from '@trinity/platform-native';

/**
 * The switcher button's label key (relative to its `rooms` area) and icon: a phone has no
 * Ctrl/Cmd+K, so it gets a plain search. The key check reads the callers' keys from here:
 * 'rooms.sidebar.space.search', 'rooms.sidebar.space.searchShortcut', 'rooms.inbox.search',
 * 'rooms.inbox.searchShortcut'.
 */
export function searchAffordance(): {
  labelKey: string;
  icon: 'search' | 'command';
} {
  return isMobileOs()
    ? { labelKey: 'search', icon: 'search' }
    : { labelKey: 'searchShortcut', icon: 'command' };
}
