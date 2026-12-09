import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LocaleService, systemLocales } from '@trinity/runtime/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTimeFormatService } from './date-time-format.service';

const store = new Map<string, string>();
let failStorage = false;

// The service talks to @capacitor/preferences directly (the repo's preference pattern), so
// stub the plugin with an in-memory map rather than the whole native layer.
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => {
      if (failStorage) {
        throw new Error('storage unavailable');
      }
      return { value: store.get(key) ?? null };
    },
    set: async ({ key, value }: { key: string; value: string }) => {
      store.set(key, value);
    },
  },
}));

const TIME_KEY = 'trinity.format.time';
const DATE_KEY = 'trinity.format.date';

/** Local wall-clock instant, so assertions hold in any timezone. */
const AFTERNOON = new Date(2026, 6, 24, 15, 45).getTime();

describe('DateTimeFormatService', () => {
  beforeEach(() => {
    store.clear();
    failStorage = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  let formatLocales = signal<readonly string[] | undefined>(undefined);
  let choice = signal('system');

  function make(): DateTimeFormatService {
    formatLocales = signal(systemLocales());
    choice = signal('system');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        DateTimeFormatService,
        { provide: LocaleService, useValue: { formatLocales, choice } },
      ],
    });
    return TestBed.inject(DateTimeFormatService);
  }

  it('defaults both axes to Match system', () => {
    const svc = make();

    expect(svc.timeFormat()).toBe('system');
    expect(svc.dateFormat()).toBe('system');
  });

  it('persists each choice and restores it on the next launch', async () => {
    const first = make();
    first.setTimeFormat('h24');
    first.setDateFormat('iso');

    expect(store.get(TIME_KEY)).toBe('h24');
    expect(store.get(DATE_KEY)).toBe('iso');

    const second = make();
    expect(second.timeFormat()).toBe('system'); // not hydrated yet
    await second.init();

    expect(second.timeFormat()).toBe('h24');
    expect(second.dateFormat()).toBe('iso');
  });

  it('keeps the defaults when storage is unavailable', async () => {
    failStorage = true;
    const svc = make();
    await expect(svc.init()).resolves.toEqual({
      kind: 'defaulted',
      reason: 'storage-unavailable',
    });

    expect(svc.timeFormat()).toBe('system');
    expect(svc.dateFormat()).toBe('system');
  });

  // This feeds every timestamp in the app, so an unrecognised stored value must not propagate
  // — it would render "undefined" in every message header rather than failing loudly.
  it('falls back to the default for a stored value it does not recognise', async () => {
    store.set(TIME_KEY, '12h'); // plausible-looking, but not an id we ship
    store.set(DATE_KEY, 'ymd');

    const svc = make();
    await svc.init();

    expect(svc.timeFormat()).toBe('system');
    expect(svc.dateFormat()).toBe('system');
    expect(svc.dateTime(AFTERNOON)).not.toContain('undefined');
  });

  it('changes the two axes independently', () => {
    const svc = make();

    svc.setTimeFormat('h24');
    expect(svc.dateFormat()).toBe('system');

    svc.setDateFormat('dmy');
    expect(svc.timeFormat()).toBe('h24');
  });

  // The row cache in the timeline depends on this: a fresh object per read would make the
  // `rows()` computed re-derive on every change-detection pass and cost every row its identity.
  it('keeps prefs identity stable until something actually changes', () => {
    const svc = make();
    const before = svc.prefs();

    expect(svc.prefs()).toBe(before);

    svc.setTimeFormat('h24');
    expect(svc.prefs()).not.toBe(before);
    expect(svc.prefs()).toBe(svc.prefs());
  });

  it('formats through the current preference', () => {
    const svc = make();

    svc.setTimeFormat('h24');
    svc.setDateFormat('iso');

    expect(svc.time(AFTERNOON)).toBe('15:45');
    expect(svc.dateOnly(AFTERNOON)).toBe('2026-07-24');
    expect(svc.dateTime(AFTERNOON)).toBe('2026-07-24, 15:45');
    expect(svc.longDateTime(AFTERNOON)).toBe('2026-07-24, 15:45:00');
  });

  // The settings page previews options the user has NOT chosen, so the samples must ignore the
  // current preference on that axis while respecting the other.
  it('samples an option without changing the stored preference', () => {
    const svc = make();
    svc.setTimeFormat('h24');

    expect(svc.sampleTime(AFTERNOON, 'h12')).toContain('3:45');
    expect(svc.sampleDate(AFTERNOON, 'dmy')).toBe('24/07/2026');

    expect(svc.timeFormat()).toBe('h24');
    expect(svc.dateFormat()).toBe('system');
  });

  it('re-reads the locale chain when the OS language changes', () => {
    const svc = make();
    const before = svc.prefs().locales;

    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en-US']);
    window.dispatchEvent(new Event('languagechange'));

    expect(svc.prefs().locales).not.toEqual(before);
    expect(svc.prefs().locales).toEqual(['de-DE', 'en-US']);
  });

  // A tag the browser really does report, and `Intl` really does refuse.
  //
  // Chromium derives `navigator.languages` from the OS locale, and a POSIX-style one —
  // `LANG=en_US`, `C`, or the `@posix` modifier — arrives as `en-US@posix`. That is not
  // valid BCP-47, so `new Intl.DateTimeFormat(['en-US@posix'])` throws a RangeError. The
  // chain goes straight into that constructor (`date-format.ts`), which runs while the
  // timeline renders — so the throw happens inside change detection and the room paints
  // nothing at all. Found by `pnpm e2e:media` failing on a box with a POSIX locale, where
  // the media bubble simply never attached.
  it('drops a locale tag Intl would refuse, rather than letting it blank the timeline', () => {
    const svc = make();

    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([
      'en-US@posix',
      'en-GB',
    ]);
    window.dispatchEvent(new Event('languagechange'));

    const locales = svc.prefs().locales;
    expect(locales).toEqual(['en-GB']);
    // The assertion that actually matters: whatever survives must be constructible.
    expect(() => new Intl.DateTimeFormat(locales as string[])).not.toThrow();
  });

  it('falls back to the runtime default when every tag is unusable', () => {
    const svc = make();

    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US@posix']);
    window.dispatchEvent(new Event('languagechange'));

    // `undefined`, not an empty array: an empty list is a valid argument to Intl meaning
    // "no preference", but it is a different thing from "we have nothing to say", and the
    // cache key in date-format.ts distinguishes them.
    expect(svc.prefs().locales).toBeUndefined();
    expect(() => new Intl.DateTimeFormat(undefined)).not.toThrow();
  });

  describe('under a chosen language', () => {
    it('formats numbers in the chosen language', () => {
      const svc = make();
      choice.set('de');
      formatLocales.set(['de']);

      expect(svc.formatNumber(1234567)).toBe('1.234.567');
    });

    it('re-formats when the language changes', () => {
      const svc = make();
      formatLocales.set(['de']);
      expect(svc.formatNumber(1234567)).toBe('1.234.567');

      formatLocales.set(['en-US']);
      expect(svc.formatNumber(1234567)).toBe('1,234,567');
    });

    it('formats a UTC calendar date in the chosen language', () => {
      const svc = make();
      formatLocales.set(['de']);

      expect(svc.formatDate(Date.UTC(2026, 6, 4), 'medium')).toBe('04.07.2026');
    });

    it('keeps the 12/24-hour setting', () => {
      const svc = make();
      formatLocales.set(['en-US']);
      svc.setTimeFormat('h24');

      expect(svc.time(AFTERNOON)).toBe('15:45');
      expect(svc.time(AFTERNOON)).not.toMatch(/AM|PM/i);
    });

    it('keeps prefs identity when the chain is replaced by an equal one', () => {
      const svc = make();
      formatLocales.set(['de', 'en']);
      const before = svc.prefs();

      formatLocales.set(['de', 'en']);

      expect(svc.prefs()).toBe(before);
    });
  });

  describe('relative and calendar labels', () => {
    const NOW = new Date(2026, 10, 8, 12).getTime();
    const ago = (ms: number) => NOW - ms;
    const MIN = 60_000;
    const DAY = 86_400_000;

    it('reads how long ago in the largest unit that fits, past days too', () => {
      const svc = make();
      (svc as unknown as { _locales: { set(v: string[]): void } })._locales.set(
        ['en'],
      );
      expect(svc.relative(ago(10_000), NOW)).toBe('now');
      // A sender's clock ahead of ours is not "in 2 min.".
      expect(svc.relative(ago(-2 * MIN), NOW)).toBe('now');
      expect(svc.relative(ago(2 * MIN), NOW)).toBe('2 min. ago');
      expect(svc.relative(ago(59.5 * MIN), NOW)).toBe('1 hr. ago');
      expect(svc.relative(ago(3 * 60 * MIN), NOW)).toBe('3 hr. ago');
      expect(svc.relative(ago(1 * DAY), NOW)).toBe('yesterday');
      expect(svc.relative(ago(3 * DAY), NOW)).toBe('3 days ago');
      expect(svc.relative(ago(14 * DAY), NOW)).toBe('2 wk. ago');
      expect(svc.relative(ago(90 * DAY), NOW)).toBe('3 mo. ago');
      expect(svc.relative(ago(800 * DAY), NOW)).toBe('2 yr. ago');
    });

    it('follows the reader’s locale', () => {
      const svc = make();
      (svc as unknown as { _locales: { set(v: string[]): void } })._locales.set(
        ['de'],
      );
      expect(svc.relative(ago(3 * DAY), NOW)).toBe('vor 3 Tagen');
      expect(svc.weekday(new Date(2026, 10, 4).getTime())).toBe('Mi');
      expect(svc.month(new Date(2026, 9, 1).getTime(), false)).toBe('Oktober');
      expect(svc.month(new Date(2025, 9, 1).getTime(), true)).toBe(
        'Oktober 2025',
      );
    });
  });
});
