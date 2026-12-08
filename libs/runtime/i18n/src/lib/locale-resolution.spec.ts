import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  isShipped,
  resolveFormatLocales,
  resolveLanguage,
  systemLocales,
} from './locale-resolution';

const shipped = ['en', 'de', 'pt', 'zh-Hans'];

describe('resolveLanguage', () => {
  it.each([
    ['system', ['de-AT', 'en'], 'de'],
    ['system', ['pt-BR'], 'pt'],
    ['system', ['fr-FR', 'de'], 'de'],
    ['system', ['fr-FR'], 'en'],
    ['system', undefined, 'en'],
    ['system', ['zh-TW'], 'en'],
    ['system', ['zh-CN'], 'zh-Hans'],
    ['de', ['en-US'], 'de'],
    ['xx', ['de'], 'de'],
    ['en-XA', ['en'], 'en'],
  ])('resolveLanguage(%s, %j) -> %s', (choice, system, expected) => {
    expect(resolveLanguage(choice, system, shipped)).toBe(expected);
  });

  it.each([
    ['en-XA', ['en-US'], 'en-XA'],
    ['system', ['en-US'], 'en'],
    ['en', ['en-US'], 'en'],
  ])(
    'prefers the exact shipped tag: resolveLanguage(%s, %j) -> %s',
    (choice, system, expected) => {
      expect(resolveLanguage(choice, system, ['en', 'en-XA'])).toBe(expected);
    },
  );
});

describe('isShipped', () => {
  it.each([
    ['de', true],
    ['de-CH', true],
    ['zh-TW', false],
    ['fr', false],
    ['system', false],
  ])('isShipped(%s) -> %s', (choice, expected) => {
    expect(isShipped(choice, shipped)).toBe(expected);
  });
});

describe('resolveFormatLocales', () => {
  it.each([
    ['system', ['fr-FR', 'en'], ['fr-FR', 'en']],
    ['system', undefined, undefined],
    ['en', ['en-GB', 'fr'], ['en-GB', 'fr']],
    ['de', ['en-US'], ['de', 'en-US']],
    ['de', ['fr', 'de-CH'], ['de-CH', 'fr']],
    ['de', undefined, ['de']],
  ])('resolveFormatLocales(%s, %j) -> %j', (choice, system, expected) => {
    expect(resolveFormatLocales(choice, system)).toEqual(expected);
  });
});

describe('systemLocales', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops tags Intl rejects and keeps the rest', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([
      'en-US@posix',
      'de-DE',
    ]);

    expect(systemLocales()).toEqual(['de-DE']);
  });
});
