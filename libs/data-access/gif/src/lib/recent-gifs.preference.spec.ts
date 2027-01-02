import { TestBed } from '@angular/core/testing';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { GifSettingsService } from './gif-settings.service';
import {
  RECENT_GIFS_PREFERENCE,
  RecentGifsPreference,
} from './recent-gifs.preference';

function setup(stored?: unknown, { unreadable = false } = {}) {
  let payload =
    stored === undefined ? null : JSON.stringify({ version: 1, value: stored });
  const adapter: PreferenceStorageAdapter = {
    read: () =>
      of(
        unreadable
          ? { kind: 'unavailable' as const, diagnostic: { code: 'unreadable' } }
          : payload === null
            ? { kind: 'missing' as const }
            : { kind: 'found' as const, payload },
      ),
    write: (request) => {
      payload = request.payload;
      return of({ kind: 'completed' as const });
    },
  };
  TestBed.configureTestingModule({
    providers: [{ provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter }],
  });
  const settings = TestBed.inject(GifSettingsService);
  const preference = TestBed.inject(RecentGifsPreference);
  const saved = (): unknown => JSON.parse(payload ?? '{}').value;
  return { preference, settings, saved };
}

describe('RecentGifsPreference', () => {
  it('is a device-local value kept out of the exported configuration', () => {
    expect(RECENT_GIFS_PREFERENCE).toMatchObject({
      scope: 'installation',
      storage: 'device-preferences',
      export: 'excluded',
      persistence: { key: 'trinity.gif.recent' },
    });
  });

  it("shows only the active provider's GIFs", async () => {
    const { preference, settings } = setup(['klipy:1', 'giphy:abc']);
    await firstValueFrom(preference.restore());

    expect(preference.ids()).toEqual(['1']);
    settings.save('giphy', 'KEY');
    expect(preference.ids()).toEqual(['abc']);
  });

  it('puts a pick first without losing what was stored, even before restore', async () => {
    const { preference, saved } = setup(['giphy:abc', 'klipy:1', 'klipy:2']);

    await firstValueFrom(preference.record('2'));

    expect(preference.ids()).toEqual(['2', '1']);
    expect(saved()).toEqual(['klipy:2', 'giphy:abc', 'klipy:1']);
  });

  it('writes nothing while the stored list cannot be read', async () => {
    const { preference, saved } = setup(['klipy:1'], { unreadable: true });

    const outcome = await firstValueFrom(preference.record('2'));

    expect(outcome.kind).toBe('unavailable');
    expect(saved()).toEqual(['klipy:1']);
  });

  it('keeps 24 in total', async () => {
    const { preference, saved } = setup(
      Array.from({ length: 24 }, (_, i) => `giphy:g${i}`),
    );

    await firstValueFrom(preference.record('7'));

    expect(saved()).toHaveLength(24);
    expect(saved()).not.toContain('giphy:g23');
  });

  it('drops stored entries that are not GIF ids, and repeats', async () => {
    const { preference } = setup([
      'klipy:1',
      'klipy:1',
      'klipy:abc',
      'tenor:2',
      7,
      'klipy:3',
    ]);
    await firstValueFrom(preference.restore());

    expect(preference.ids()).toEqual(['1', '3']);
  });

  it('keeps the GIFs of a service it does not know', async () => {
    const { preference, saved } = setup(['tenor:2', 'klipy:1']);

    await firstValueFrom(preference.record('3'));

    expect(preference.ids()).toEqual(['3', '1']);
    expect(saved()).toEqual(['klipy:3', 'tenor:2', 'klipy:1']);
  });

  it('is empty when the stored value is not a list', async () => {
    const { preference } = setup('klipy:1');
    await firstValueFrom(preference.restore());

    expect(preference.ids()).toEqual([]);
  });
});
