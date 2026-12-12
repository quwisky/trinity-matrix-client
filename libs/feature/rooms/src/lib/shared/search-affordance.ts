import { isMobileOs } from '@trinity/platform-native';

/** The switcher button's label key (relative to its `rooms` area) and icon: a phone has no Ctrl/Cmd+K, so it gets a plain search. */
export function searchAffordance(): {
  labelKey: string;
  icon: 'search' | 'command';
} {
  return isMobileOs()
    ? { labelKey: 'search', icon: 'search' }
    : { labelKey: 'searchShortcut', icon: 'command' };
}
