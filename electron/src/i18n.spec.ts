import { beforeEach, describe, expect, it, vi } from 'vitest';

const getLocale = vi.hoisted(() => vi.fn(() => 'en-US'));
vi.mock('electron', () => ({ app: { getLocale } }));

import { t } from './i18n';

describe('t', () => {
  // Braces matter: a function returned from the hook would run as its teardown.
  beforeEach(() => {
    getLocale.mockReturnValue('en-US');
  });

  it('fills named parameters', () => {
    expect(t('update.available', { app: 'Trinity', version: '1.2.3' })).toBe(
      'Trinity 1.2.3 is available',
    );
  });

  it.each(['de-DE', ''])('reads in English for the locale "%s"', (locale) => {
    getLocale.mockReturnValue(locale);
    expect(t('tray.quit')).toBe('Quit');
  });

  it.each(['hu', 'hu-HU'])(
    'reads in Hungarian for the locale "%s"',
    (locale) => {
      getLocale.mockReturnValue(locale);
      expect(t('tray.quit')).toBe('Kilépés');
      expect(t('tray.open', { app: 'Trinity' })).toBe('Trinity megnyitása');
    },
  );

  it('reads in English when the locale cannot be read', () => {
    getLocale.mockImplementation(() => {
      throw new Error('not ready');
    });
    expect(t('tray.quit')).toBe('Quit');
  });
});
