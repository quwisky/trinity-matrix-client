import { describe, expect, it } from 'vitest';
import {
  buildGifByIdsUrl,
  buildGifCategoriesUrl,
  buildGifRequestUrl,
  parseGifCategories,
  parseGifPage,
  parseGifResults,
} from './gif-providers';
import { isGifId } from './stored-gifs.model';

describe('buildGifRequestUrl', () => {
  it('builds a KLIPY search URL with key, query and gif filters', () => {
    const url = new URL(buildGifRequestUrl('klipy', 'cat', 'KEY', 24));
    expect(url.origin + url.pathname).toBe('https://api.klipy.com/v2/search');
    expect(url.searchParams.get('q')).toBe('cat');
    expect(url.searchParams.get('key')).toBe('KEY');
    expect(url.searchParams.get('limit')).toBe('24');
    expect(url.searchParams.get('media_filter')).toContain('gif');
    expect(url.searchParams.get('contentfilter')).toBe('high');
    // Tenor's registered-app identifier; KLIPY authenticates on `key` alone, so carrying
    // it over would send a parameter naming a service we no longer talk to.
    expect(url.searchParams.has('client_key')).toBe(false);
  });

  it('targets the KLIPY featured feed when the query is null', () => {
    const url = new URL(buildGifRequestUrl('klipy', null, 'KEY', 24));
    expect(url.pathname).toBe('/v2/featured');
    expect(url.searchParams.has('q')).toBe(false);
  });

  it('builds a Giphy search URL with api_key, query and rating', () => {
    const url = new URL(buildGifRequestUrl('giphy', 'dog', 'KEY', 12));
    expect(url.origin + url.pathname).toBe(
      'https://api.giphy.com/v1/gifs/search',
    );
    expect(url.searchParams.get('q')).toBe('dog');
    expect(url.searchParams.get('api_key')).toBe('KEY');
    expect(url.searchParams.get('limit')).toBe('12');
    expect(url.searchParams.get('rating')).toBe('pg-13');
  });

  it('targets the Giphy trending feed when the query is null', () => {
    const url = new URL(buildGifRequestUrl('giphy', null, 'KEY', 12));
    expect(url.pathname).toBe('/v1/gifs/trending');
    expect(url.searchParams.has('q')).toBe(false);
  });
});

describe('parseGifResults', () => {
  it('normalizes KLIPY results and skips items missing a gif url', () => {
    const body = {
      results: [
        {
          id: '1',
          content_description: 'a cat',
          media_formats: {
            gif: { url: 'https://x/gif', dims: [200, 100] },
            tinygif: { url: 'https://x/tiny', dims: [100, 50] },
          },
        },
        // Missing the full `gif` format → dropped.
        { id: '2', media_formats: { tinygif: { url: 'https://x/only-tiny' } } },
      ],
    };
    const out = parseGifResults('klipy', body);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: '1',
      description: 'a cat',
      url: 'https://x/gif',
      previewUrl: 'https://x/tiny',
      width: 200,
      height: 100,
      previewWidth: 100,
      previewHeight: 50,
    });
  });

  it('falls back to the full gif as its own preview when tinygif is absent', () => {
    const out = parseGifResults('klipy', {
      results: [
        {
          id: '3',
          media_formats: { gif: { url: 'https://x/g', dims: [1, 1] } },
        },
      ],
    });
    expect(out[0].previewUrl).toBe('https://x/g');
  });

  it('normalizes Giphy results, coercing string dimensions to numbers', () => {
    const body = {
      data: [
        {
          id: 'g1',
          title: 'a dog',
          images: {
            original: { url: 'https://x/orig', width: '480', height: '270' },
            fixed_width: { url: 'https://x/fw', width: '200', height: '112' },
          },
        },
      ],
    };
    const out = parseGifResults('giphy', body);
    expect(out[0]).toMatchObject({
      id: 'g1',
      description: 'a dog',
      url: 'https://x/orig',
      previewUrl: 'https://x/fw',
      width: 480,
      height: 270,
      previewWidth: 200,
      previewHeight: 112,
    });
  });

  it('returns [] for a malformed or empty body', () => {
    expect(parseGifResults('klipy', null)).toEqual([]);
    expect(parseGifResults('klipy', {})).toEqual([]);
    expect(parseGifResults('giphy', { data: 'nope' })).toEqual([]);
  });
});

describe('paging', () => {
  const giphyNext = (
    pagination: Record<string, number>,
    query: string | null = 'cat',
  ) => parseGifPage('giphy', { data: [], pagination }, query).next;

  it('sends the KLIPY cursor back as pos', () => {
    const url = new URL(buildGifRequestUrl('klipy', 'cat', 'KEY', 24, 'Mg=='));
    expect(url.searchParams.get('pos')).toBe('Mg==');
    expect(url.searchParams.has('offset')).toBe(false);
  });

  it('reads the KLIPY next cursor, and an empty one ends the list', () => {
    expect(parseGifPage('klipy', { next: 'Mg==' }, 'cat').next).toBe('Mg==');
    expect(parseGifPage('klipy', { next: '' }, 'cat').next).toBeNull();
    expect(parseGifPage('klipy', null, 'cat').next).toBeNull();
  });

  it('sends the GIPHY cursor as offset', () => {
    const url = new URL(buildGifRequestUrl('giphy', null, 'KEY', 24, '48'));
    expect(url.searchParams.get('offset')).toBe('48');
  });

  it('cuts a GIPHY search to 50 characters', () => {
    const url = new URL(buildGifRequestUrl('giphy', 'a'.repeat(60), 'KEY', 24));
    expect(url.searchParams.get('q')).toBe('a'.repeat(50));
  });

  it('continues GIPHY from the end of this page until total_count', () => {
    expect(giphyNext({ offset: 0, count: 24, total_count: 100 })).toBe('24');
    expect(giphyNext({ offset: 24, count: 24 })).toBe('48');
    expect(giphyNext({ offset: 76, count: 24, total_count: 100 })).toBeNull();
    expect(giphyNext({ offset: 24, count: 0 })).toBeNull();
    expect(giphyNext({})).toBeNull();
  });

  it('stops GIPHY at offset 4999 for search and 499 for trending', () => {
    expect(giphyNext({ offset: 4975, count: 24 })).toBe('4999');
    expect(giphyNext({ offset: 4976, count: 24 })).toBeNull();
    expect(giphyNext({ offset: 475, count: 24 }, null)).toBe('499');
    expect(giphyNext({ offset: 476, count: 24 }, null)).toBeNull();
  });
});

describe('categories and by-id lookups', () => {
  it('asks KLIPY for featured categories with the content filter', () => {
    const url = new URL(buildGifCategoriesUrl('klipy', 'KEY'));
    expect(url.pathname).toBe('/v2/categories');
    expect(url.searchParams.get('type')).toBe('featured');
    expect(url.searchParams.get('contentfilter')).toBe('high');
    expect(url.searchParams.has('locale')).toBe(false);
  });

  it('asks GIPHY for its categories', () => {
    const url = new URL(buildGifCategoriesUrl('giphy', 'KEY'));
    expect(url.pathname).toBe('/v1/gifs/categories');
    expect(url.searchParams.get('api_key')).toBe('KEY');
  });

  it('asks each provider for GIFs by id', () => {
    const klipy = new URL(buildGifByIdsUrl('klipy', ['2', '1'], 'KEY'));
    expect(klipy.pathname).toBe('/v2/posts');
    expect(klipy.searchParams.get('ids')).toBe('2,1');
    const giphy = new URL(buildGifByIdsUrl('giphy', ['b', 'a'], 'KEY'));
    expect(giphy.pathname).toBe('/v1/gifs');
    expect(giphy.searchParams.get('ids')).toBe('b,a');
    expect(giphy.searchParams.get('rating')).toBe('pg-13');
  });

  it('reads at most 8 categories from either provider', () => {
    const tags = Array.from({ length: 10 }, (_, i) => ({
      searchterm: `t${i}`,
      image: `https://x/${i}`,
    }));
    expect(parseGifCategories('klipy', { tags })).toHaveLength(8);
    expect(parseGifCategories('klipy', { tags })[0]).toEqual({
      term: 't0',
      previewUrl: 'https://x/0',
    });
    expect(
      parseGifCategories('giphy', {
        data: [
          {
            name: 'actions',
            gif: { images: { fixed_width: { url: 'https://x/a' } } },
          },
          { name: 'bare' },
        ],
      }),
    ).toEqual([
      { term: 'actions', previewUrl: 'https://x/a' },
      { term: 'bare', previewUrl: null },
    ]);
  });

  it('reads nothing from a bad answer', () => {
    expect(parseGifCategories('klipy', null)).toEqual([]);
    expect(parseGifCategories('klipy', { tags: [null, {}] })).toEqual([]);
    expect(parseGifCategories('giphy', { data: 'nope' })).toEqual([]);
    expect(parseGifResults('klipy', { results: [null] })).toEqual([]);
    expect(parseGifResults('giphy', { data: [null] })).toEqual([]);
  });

  it('describes a KLIPY GIF by its title when content_description is empty', () => {
    const [gif] = parseGifResults('klipy', {
      results: [
        {
          id: '1',
          title: 'Space Cat',
          content_description: '',
          media_formats: { gif: { url: 'https://x/g', dims: [1, 1] } },
        },
      ],
    });
    expect(gif.description).toBe('Space Cat');
  });
});

describe('isGifId', () => {
  it('accepts for KLIPY only integers it will not refuse the request for', () => {
    expect(isGifId('klipy', '2525964843568523')).toBe(true);
    expect(isGifId('klipy', '0123')).toBe(false);
    expect(isGifId('klipy', '9'.repeat(30))).toBe(false);
  });
});
