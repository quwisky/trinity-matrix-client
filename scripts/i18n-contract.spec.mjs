import { describe, expect, it } from 'vitest';
import { checkTranslation } from './i18n-contract.mjs';

const en = {
  a: {
    hello: 'Hello {name}',
    n: '{count, plural, one {# item} other {# items}}',
  },
};

describe('translation contract', () => {
  it('accepts a faithful translation', () => {
    expect(checkTranslation(en, { a: { hello: 'Hallo {name}' } })).toEqual([]);
  });

  it('reports an unknown key', () => {
    expect(checkTranslation(en, { a: { bye: 'Tschüss' } })[0]).toMatch(
      /a\.bye.*not in en/,
    );
  });

  it('reports an unknown parameter', () => {
    expect(checkTranslation(en, { a: { hello: 'Hallo {nam}' } })[0]).toMatch(
      /a\.hello.*nam/,
    );
  });

  it('reports unparseable ICU', () => {
    expect(
      checkTranslation(en, { a: { n: '{count, plural, one {# Ding' } })[0],
    ).toMatch(/a\.n/);
  });

  it('allows extra plural categories', () => {
    expect(
      checkTranslation(en, {
        a: { n: '{count, plural, one {#} few {#} many {#} other {#}}' },
      }),
    ).toEqual([]);
  });
});
