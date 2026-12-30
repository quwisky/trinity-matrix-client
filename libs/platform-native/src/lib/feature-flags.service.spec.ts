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
const SLIDING_SYNC_KEY = 'trinity.flags.sliding-sync';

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

  describe('rich text composer', () => {
    it('is off until the person opts in, and persists the choice', async () => {
      const svc = service();
      await svc.init();
      expect(svc.richTextComposer()).toBe(false);

      svc.setRichTextComposer(true);
      expect(svc.richTextComposer()).toBe(true);
      expect(set).toHaveBeenCalledWith({
        key: 'trinity.flags.rich-text-composer',
        value: 'true',
      });
    });
  });

  describe('server administration', () => {
    const SERVER_ADMIN_KEY = 'trinity.flags.server-admin';

    it('is off until the person opts in, and persists the choice', async () => {
      const svc = service();
      await svc.init();
      expect(svc.serverAdmin()).toBe(false);

      svc.setServerAdmin(true);
      expect(svc.serverAdmin()).toBe(true);
      expect(set).toHaveBeenCalledWith({
        key: SERVER_ADMIN_KEY,
        value: 'true',
      });
    });

    it('restores a stored opt-in on init', async () => {
      stored({ [SERVER_ADMIN_KEY]: 'true' });
      const svc = service();
      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });
      expect(svc.serverAdmin()).toBe(true);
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

  describe('sliding sync', () => {
    it('is off until the person opts in', async () => {
      const svc = service();
      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });
      expect(svc.slidingSync()).toBe(false);
    });

    it('restores a stored opt-in on init', async () => {
      stored({ [SLIDING_SYNC_KEY]: 'true' });
      const svc = service();
      await expect(svc.init()).resolves.toEqual({ kind: 'ready' });
      expect(svc.slidingSync()).toBe(true);
    });

    it('ignores an invalid stored value and reports the default', async () => {
      stored({ [SLIDING_SYNC_KEY]: 'yes' });
      const svc = service();
      expect((await svc.init()).kind).toBe('defaulted');
      expect(svc.slidingSync()).toBe(false);
    });

    it('persists a toggle and moves the signal at once', () => {
      const svc = service();
      svc.setSlidingSync(true);
      expect(svc.slidingSync()).toBe(true);
      expect(set).toHaveBeenCalledWith({
        key: SLIDING_SYNC_KEY,
        value: 'true',
      });
      svc.setSlidingSync(false);
      expect(svc.slidingSync()).toBe(false);
      expect(set).toHaveBeenCalledWith({
        key: SLIDING_SYNC_KEY,
        value: 'false',
      });
    });
  });
});
