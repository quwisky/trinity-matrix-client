import type {
  GifCategory,
  GifPage,
  GifProviderId,
  GifResult,
} from './gif.model';

// KLIPY is a drop-in for the Tenor API it replaces, so the paths, parameter names and
// response shape below are Tenor's and the parser is the Tenor one renamed.
const KLIPY_BASE = 'https://api.klipy.com/v2';
const GIPHY_BASE = 'https://api.giphy.com/v1/gifs';

// GIPHY refuses longer queries and larger offsets.
const GIPHY_QUERY_LENGTH = 50;
const GIPHY_LAST_SEARCH_OFFSET = 4999;
const GIPHY_LAST_TRENDING_OFFSET = 499;

/** Two rows, so that the trending GIFs show below them. */
const CATEGORY_LIMIT = 4;

/**
 * Build a provider's request URL. A null `query` targets the trending feed; otherwise search.
 * Results are content-filtered to a safe rating and capped at `limit`.
 */
export function buildGifRequestUrl(
  provider: GifProviderId,
  query: string | null,
  apiKey: string,
  limit: number,
  cursor: string | null = null,
): string {
  if (provider === 'klipy') {
    // No `client_key`: it was Tenor's app identifier; KLIPY authenticates on `key` alone.
    const params = new URLSearchParams({
      key: apiKey,
      limit: String(limit),
      media_filter: 'gif,tinygif',
      contentfilter: 'high',
    });
    if (query) {
      params.set('q', query);
    }
    if (cursor) {
      params.set('pos', cursor);
    }
    return `${KLIPY_BASE}/${query ? 'search' : 'featured'}?${params.toString()}`;
  }
  const params = new URLSearchParams({
    api_key: apiKey,
    limit: String(limit),
    rating: 'pg-13',
  });
  if (query) {
    params.set('q', Array.from(query).slice(0, GIPHY_QUERY_LENGTH).join(''));
    params.set('bundle', 'messaging_non_clips');
  }
  if (cursor) {
    params.set('offset', cursor);
  }
  return `${GIPHY_BASE}/${query ? 'search' : 'trending'}?${params.toString()}`;
}

export function buildGifCategoriesUrl(
  provider: GifProviderId,
  apiKey: string,
): string {
  if (provider === 'klipy') {
    const params = new URLSearchParams({
      key: apiKey,
      type: 'featured',
      contentfilter: 'high',
    });
    return `${KLIPY_BASE}/categories?${params.toString()}`;
  }
  const params = new URLSearchParams({ api_key: apiKey });
  return `${GIPHY_BASE}/categories?${params.toString()}`;
}

export function buildGifByIdsUrl(
  provider: GifProviderId,
  ids: readonly string[],
  apiKey: string,
): string {
  if (provider === 'klipy') {
    // `posts` takes no content filter.
    const params = new URLSearchParams({
      key: apiKey,
      ids: ids.join(','),
      media_filter: 'gif,tinygif',
    });
    return `${KLIPY_BASE}/posts?${params.toString()}`;
  }
  const params = new URLSearchParams({
    api_key: apiKey,
    ids: ids.join(','),
    rating: 'pg-13',
  });
  return `${GIPHY_BASE}?${params.toString()}`;
}

export function parseGifPage(
  provider: GifProviderId,
  body: unknown,
  query: string | null,
): GifPage {
  return {
    items: parseGifResults(provider, body),
    next:
      provider === 'klipy' ? klipyNext(body) : giphyNext(body, query !== null),
  };
}

function klipyNext(body: unknown): string | null {
  const next = (body as { next?: unknown } | null)?.next;
  return typeof next === 'string' && next ? next : null;
}

function giphyNext(body: unknown, isSearch: boolean): string | null {
  const pagination = (
    body as {
      pagination?: {
        offset?: number;
        count?: number;
        total_count?: number;
      };
    } | null
  )?.pagination;
  const next = (pagination?.offset ?? NaN) + (pagination?.count ?? NaN);
  const last = isSearch ? GIPHY_LAST_SEARCH_OFFSET : GIPHY_LAST_TRENDING_OFFSET;
  const hasMore =
    (pagination?.count ?? 0) > 0 &&
    next <= last &&
    next < (pagination?.total_count ?? Infinity);
  return hasMore ? String(next) : null;
}

export function parseGifCategories(
  provider: GifProviderId,
  body: unknown,
): GifCategory[] {
  const categories =
    provider === 'klipy'
      ? parseKlipyCategories(body)
      : parseGiphyCategories(body);
  return categories.slice(0, CATEGORY_LIMIT);
}

function parseKlipyCategories(body: unknown): GifCategory[] {
  const tags = (
    body as {
      tags?: ({ searchterm?: string; image?: string } | null)[];
    } | null
  )?.tags;
  if (!Array.isArray(tags)) return [];
  return tags.flatMap((tag) =>
    tag?.searchterm
      ? [{ term: tag.searchterm, previewUrl: tag.image || null }]
      : [],
  );
}

function parseGiphyCategories(body: unknown): GifCategory[] {
  const data = (
    body as {
      data?: ({ name?: string; gif?: GiphyItem } | null)[];
    } | null
  )?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((category) => {
    if (!category?.name) return [];
    const images = category.gif?.images;
    const previewUrl = images?.fixed_width?.url || images?.original?.url;
    return [{ term: category.name, previewUrl: previewUrl || null }];
  });
}

/** Normalize a provider's JSON body into GifResults, dropping malformed items. */
export function parseGifResults(
  provider: GifProviderId,
  body: unknown,
): GifResult[] {
  return provider === 'klipy' ? parseKlipy(body) : parseGiphy(body);
}

interface KlipyFormat {
  url?: string;
  dims?: number[];
}
interface KlipyItem {
  id?: string;
  title?: string;
  content_description?: string;
  media_formats?: { gif?: KlipyFormat; tinygif?: KlipyFormat };
}

function parseKlipy(body: unknown): GifResult[] {
  const results = (body as { results?: KlipyItem[] } | null)?.results;
  if (!Array.isArray(results)) {
    return [];
  }
  const out: GifResult[] = [];
  for (const item of results) {
    const gif = item?.media_formats?.gif;
    const preview = item?.media_formats?.tinygif ?? gif;
    if (!item?.id || !gif?.url || !preview?.url) {
      continue;
    }
    out.push({
      id: item.id,
      description: item.content_description || item.title || '',
      previewUrl: preview.url,
      previewWidth: preview.dims?.[0] ?? 0,
      previewHeight: preview.dims?.[1] ?? 0,
      url: gif.url,
      width: gif.dims?.[0] ?? 0,
      height: gif.dims?.[1] ?? 0,
    });
  }
  return out;
}

interface GiphyImage {
  url?: string;
  width?: string;
  height?: string;
}
interface GiphyItem {
  id?: string;
  title?: string;
  images?: { original?: GiphyImage; fixed_width?: GiphyImage };
}

function parseGiphy(body: unknown): GifResult[] {
  const data = (body as { data?: GiphyItem[] } | null)?.data;
  if (!Array.isArray(data)) {
    return [];
  }
  const out: GifResult[] = [];
  for (const item of data) {
    const original = item?.images?.original;
    const preview = item?.images?.fixed_width ?? original;
    if (!item?.id || !original?.url || !preview?.url) {
      continue;
    }
    out.push({
      id: item.id,
      description: item.title ?? '',
      previewUrl: preview.url,
      previewWidth: toInt(preview.width),
      previewHeight: toInt(preview.height),
      url: original.url,
      width: toInt(original.width),
      height: toInt(original.height),
    });
  }
  return out;
}

/** Giphy reports dimensions as numeric strings; coerce to a safe integer. */
function toInt(value: string | undefined): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : 0;
}
