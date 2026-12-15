import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Preferences } from '@capacitor/preferences';
import { FeatureFlagsService } from './feature-flags.service';

vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: vi.fn(), set: vi.fn() },
}));

const get = Preferences.get as unknown as Mock;
const set = Preferences.set as unknown as Mock;

const DEFER_MEDIA_KEY = 'trinity.flags.defer-media-while-scrolling';
const FLING_PLACEHOLDERS_KEY = 'trinity.flags.fling-placeholders';

/** Answer `Preferences.get` from a key → stored value table; unlisted keys hold nothing. */
function stored(values: Record<string, string>): void {
  get.mockImplementation(async ({ key }: { key: string }) => ({
    value: values[key] ?? null,
  }));
}

describe('FeatureFlagsService', () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ value: null });
    set.mockReset().mockResolvedValue(undefined);
  });

  function service(): FeatureFlagsService {
    TestBed.configureTestingModule({ providers: [FeatureFlagsService] });
    return TestBed.inject(FeatureFlagsService);
  }

  it('keeps the defaults when storage throws', async () => {
    get.mockRejectedValue(new Error('unavailable'));
    const svc = service();
    await expect(svc.init()).resolves.toEqual({
      kind: 'defaulted',
      reason: 'storage-unavailable',
    });
    expect(svc.deferMediaWhileScrolling()).toBe(false);
    expect(svc.flingPlaceholders()).toBe(false);
  });

  describe('defer media while scrolling', () => {
    it('is off until the person opts in', async () => {
      const svc = service();
      expect(svc.deferMediaWhileScrolling()).toBe(false);
      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });
      expect(svc.deferMediaWhileScrolling()).toBe(false);
    });

    it('restores a stored opt-in on init, independently of the other flags', async () => {
      stored({ [DEFER_MEDIA_KEY]: 'true', [FLING_PLACEHOLDERS_KEY]: 'false' });
      const svc = service();

      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });

      expect(svc.deferMediaWhileScrolling()).toBe(true);
      expect(svc.flingPlaceholders()).toBe(false);
    });

    it('keeps it off and reports an invalid stored value', async () => {
      stored({ [DEFER_MEDIA_KEY]: 'yes', [FLING_PLACEHOLDERS_KEY]: 'true' });
      const svc = service();

      await expect(svc.init()).resolves.toEqual({
        kind: 'defaulted',
        reason: 'invalid-stored-value',
      });

      expect(svc.deferMediaWhileScrolling()).toBe(false);
      // The valid flag beside it is still applied.
      expect(svc.flingPlaceholders()).toBe(true);
    });

    it('persists a toggle and moves the signal at once', () => {
      const svc = service();

      svc.setDeferMediaWhileScrolling(true);
      expect(svc.deferMediaWhileScrolling()).toBe(true);
      expect(set).toHaveBeenCalledWith({ key: DEFER_MEDIA_KEY, value: 'true' });

      svc.setDeferMediaWhileScrolling(false);
      expect(svc.deferMediaWhileScrolling()).toBe(false);
      expect(set).toHaveBeenLastCalledWith({
        key: DEFER_MEDIA_KEY,
        value: 'false',
      });
    });
  });

  describe('fling placeholders', () => {
    it('is off until the person opts in', async () => {
      const svc = service();
      expect(svc.flingPlaceholders()).toBe(false);
      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });
      expect(svc.flingPlaceholders()).toBe(false);
    });

    it('restores a stored opt-in on init, independently of the other flags', async () => {
      stored({ [FLING_PLACEHOLDERS_KEY]: 'true', [DEFER_MEDIA_KEY]: 'false' });
      const svc = service();

      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });

      expect(svc.flingPlaceholders()).toBe(true);
      expect(svc.deferMediaWhileScrolling()).toBe(false);
    });

    it('keeps it off and reports an invalid stored value', async () => {
      stored({ [FLING_PLACEHOLDERS_KEY]: '1', [DEFER_MEDIA_KEY]: 'true' });
      const svc = service();

      await expect(svc.init()).resolves.toEqual({
        kind: 'defaulted',
        reason: 'invalid-stored-value',
      });

      expect(svc.flingPlaceholders()).toBe(false);
      expect(svc.deferMediaWhileScrolling()).toBe(true);
    });

    it('persists a toggle and moves the signal at once', () => {
      const svc = service();

      svc.setFlingPlaceholders(true);
      expect(svc.flingPlaceholders()).toBe(true);
      expect(set).toHaveBeenCalledWith({
        key: FLING_PLACEHOLDERS_KEY,
        value: 'true',
      });

      svc.setFlingPlaceholders(false);
      expect(svc.flingPlaceholders()).toBe(false);
      expect(set).toHaveBeenLastCalledWith({
        key: FLING_PLACEHOLDERS_KEY,
        value: 'false',
      });
    });
  });
});
