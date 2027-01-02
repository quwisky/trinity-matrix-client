import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import {
  FavouriteGifsService,
  GifService,
  GifSettingsService,
  RecentGifsPreference,
  type GifProviderId,
  type GifResult,
} from '@trinity/data-access/gif';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { GifPickerSource } from './gif-picker-source';

const gif = (id: string, description = `GIF ${id}`): GifResult => ({
  id,
  description,
  previewUrl: `https://gifs.test/${id}/small`,
  previewWidth: 200,
  previewHeight: 100,
  url: `https://gifs.test/${id}`,
  width: 400,
  height: 200,
});
const idsUpTo = (count: number) =>
  Array.from({ length: count }, (_, i) => `${i + 1}`);

function setup(known: (id: string) => boolean = () => true) {
  const provider = signal<GifProviderId>('klipy');
  const favouriteIds = signal<ReadonlySet<string>>(new Set());
  const recentIds = signal<readonly string[]>([]);
  const saveFailed = new Subject<void>();
  const projection = { runs: 0 };
  const gifs = {
    page: vi.fn(() => of({ items: [gif('1')], next: 'more' })),
    categories: vi.fn(() => of([{ term: 'happy', previewUrl: null }])),
    byIds: vi.fn((ids: readonly string[]) =>
      of(ids.filter(known).map((id) => gif(id))),
    ),
  };
  const toggle = vi.fn();
  const show = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      GifPickerSource,
      MockProvider(GifSettingsService, { provider: provider.asReadonly() }),
      MockProvider(GifService, gifs),
      MockProvider(FavouriteGifsService, {
        ids: favouriteIds.asReadonly(),
        saveFailed,
        run: () =>
          new Observable<void>(() => {
            projection.runs++;
            return () => projection.runs--;
          }),
        toggle,
      }),
      MockProvider(RecentGifsPreference, {
        ids: recentIds.asReadonly(),
        restore: () =>
          new Observable((subscriber) => {
            recentIds.set(['7', '5']);
            subscriber.next({ kind: 'completed' } as never);
            subscriber.complete();
          }),
      }),
      MockProvider(TrnToastService, { show }),
    ],
  });
  return {
    source: TestBed.inject(GifPickerSource),
    provider,
    favouriteIds,
    saveFailed,
    projection,
    gifs,
    toggle,
    show,
  };
}

describe('GifPickerSource', () => {
  it('names the service in the search field and credits it', () => {
    const { source, provider } = setup();
    expect(source.searchLabel()).toBe('Search KLIPY');
    expect(source.attribution()).toBe('Powered by KLIPY');

    provider.set('giphy');

    expect(source.searchLabel()).toBe('Search GIPHY');
    expect(source.attribution()).toBe('Powered by GIPHY');
  });

  it('pages trending and search results of the service', async () => {
    const { source, gifs } = setup();

    const page = await firstValueFrom(source.page({ kind: 'trending' }, null));
    await firstValueFrom(source.page({ kind: 'search', query: 'cat' }, 'more'));

    expect(page).toEqual({ items: [gif('1')], next: 'more' });
    expect(gifs.page.mock.calls).toEqual([
      [null, null],
      ['cat', 'more'],
    ]);
  });

  it('names a GIF without a description', async () => {
    const { source, gifs } = setup();
    gifs.page.mockReturnValue(of({ items: [gif('1', '')], next: '' }));

    const { items } = await firstValueFrom(
      source.page({ kind: 'trending' }, null),
    );

    expect(items[0].description).toBe('GIF');
  });

  it('pages the favourites 24 at a time, without the ones the service lost', async () => {
    const { source, favouriteIds, gifs } = setup((id) => id !== '2');
    favouriteIds.set(new Set(idsUpTo(30)));

    const first = await firstValueFrom(
      source.page({ kind: 'favourites' }, null),
    );
    const second = await firstValueFrom(
      source.page({ kind: 'favourites' }, first.next),
    );

    expect(gifs.byIds.mock.calls).toEqual([
      [idsUpTo(24)],
      [['25', '26', '27', '28', '29', '30']],
    ]);
    expect(first.items.map(({ id }) => id)).toEqual(
      idsUpTo(24).filter((id) => id !== '2'),
    );
    expect(second.items).toHaveLength(6);
    expect(second.next).toBeNull();
  });

  it('has one page for exactly 24 favourites', async () => {
    const { source, favouriteIds } = setup();
    favouriteIds.set(new Set(idsUpTo(24)));

    const page = await firstValueFrom(
      source.page({ kind: 'favourites' }, null),
    );

    expect(page.items).toHaveLength(24);
    expect(page.next).toBeNull();
  });

  it('skips no favourite when one is removed between two pages', async () => {
    const { source, favouriteIds } = setup();
    favouriteIds.set(new Set(idsUpTo(25)));
    const { next } = await firstValueFrom(
      source.page({ kind: 'favourites' }, null),
    );

    favouriteIds.set(new Set(idsUpTo(25).slice(1)));
    const { items } = await firstValueFrom(
      source.page({ kind: 'favourites' }, next),
    );

    expect(items.map(({ id }) => id)).toEqual(['25']);
  });

  it('reads the recent GIFs of this device, in one page', async () => {
    const { source, gifs } = setup();

    const page = await firstValueFrom(source.page({ kind: 'recent' }, null));

    expect(gifs.byIds).toHaveBeenCalledExactlyOnceWith(['7', '5']);
    expect(page.items.map(({ id }) => id)).toEqual(['7', '5']);
    expect(page.next).toBeNull();
  });

  it('keeps the favourites up to date while it exists', () => {
    const { projection } = setup();
    expect(projection.runs).toBe(1);

    TestBed.resetTestingModule();

    expect(projection.runs).toBe(0);
  });

  it('passes a star on', () => {
    const { source, toggle } = setup();

    source.toggleFavourite(gif('1'));

    expect(toggle).toHaveBeenCalledExactlyOnceWith('1');
  });

  it('says each time that a star could not be saved, once for all pickers and also when they are gone', () => {
    const { saveFailed, show } = setup();
    const another = createEnvironmentInjector(
      [GifPickerSource],
      TestBed.inject(EnvironmentInjector),
    );
    another.get(GifPickerSource);

    saveFailed.next();

    expect(show).toHaveBeenCalledExactlyOnceWith(
      'The favourite could not be saved.',
      { duration: 4000, variant: 'danger' },
    );

    another.destroy();
    saveFailed.next();

    expect(show).toHaveBeenCalledTimes(2);
  });
});
