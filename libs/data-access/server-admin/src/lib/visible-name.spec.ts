import { describe, expect, it } from 'vitest';
import { visibleName } from './visible-name';

describe('visibleName', () => {
  it.each([
    ['nothing', ''],
    ['no text', undefined],
    ['spaces', ' \t\u00a0\u3000'],
    ['zero-width characters', '\u200b\u200d\u2060\ufeff'],
    ['direction marks', '\u202e\u2066'],
    ['fillers drawn as blanks', '\u3164\u115f\uffa0\u2800'],
  ])('has none for %s', (_case, value) => {
    expect(visibleName(value)).toBeNull();
  });

  it.each(['Lounge', ' Lounge ', '\u200bx', '0', '🎬', 'مقهى'])(
    'leaves "%s" as it is',
    (name) => {
      expect(visibleName(name)).toBe(name);
    },
  );
});
