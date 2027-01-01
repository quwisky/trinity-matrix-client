import { Injectable, inject } from '@angular/core';
import {
  Observable,
  catchError,
  defer,
  from,
  map,
  of,
  switchMap,
  throwError,
} from 'rxjs';
import { displaySafeMime } from '@trinity/util/matrix';
import { GifSettingsService } from './gif-settings.service';
import {
  buildGifByIdsUrl,
  buildGifCategoriesUrl,
  buildGifRequestUrl,
  parseGifCategories,
  parseGifPage,
  parseGifResults,
} from './gif-providers';
import type {
  GifCategory,
  GifPage,
  GifProviderId,
  GifResult,
} from './gif.model';
import { isGifId } from './stored-gifs.model';

/** How many GIFs to fetch per request. */
const RESULT_LIMIT = 24;

/**
 * Searches and looks up GIFs at the configured provider (KLIPY or Giphy) and downloads a chosen GIF as a
 * `File` for the media send path. Provider and key come from {@link GifSettingsService};
 * callers should only reach these once {@link GifSettingsService.configured} is true.
 */
@Injectable({ providedIn: 'root' })
export class GifService {
  private readonly settings = inject(GifSettingsService);

  /** Trending GIFs, for the empty-query state. */
  trending(): Observable<GifResult[]> {
    return this.search('');
  }

  /** Search GIFs; a blank query falls back to {@link trending}. */
  search(query: string): Observable<GifResult[]> {
    return this.page(query, null).pipe(map((page) => [...page.items]));
  }

  /** One page of search results, or of the trending feed for a null or blank query. */
  page(query: string | null, cursor: string | null): Observable<GifPage> {
    const term = query?.trim() || null;
    return this.request<GifPage>(
      (provider, apiKey) =>
        buildGifRequestUrl(provider, term, apiKey, RESULT_LIMIT, cursor),
      (provider, body) => parseGifPage(provider, body, term),
      { items: [], next: null },
    );
  }

  /** At most 8 categories; empty on any failure, since the picker works without them. */
  categories(): Observable<readonly GifCategory[]> {
    return this.request<readonly GifCategory[]>(
      buildGifCategoriesUrl,
      parseGifCategories,
      [],
    ).pipe(catchError(() => of([])));
  }

  /** The GIFs of the active provider in the order given; missing ones are left out. */
  byIds(ids: readonly string[]): Observable<readonly GifResult[]> {
    return defer(() => {
      const active = this.settings.provider();
      const usable = ids.filter((id) => isGifId(active, id));
      if (usable.length === 0) {
        return of([]);
      }
      return this.request<readonly GifResult[]>(
        (provider, apiKey) => buildGifByIdsUrl(provider, usable, apiKey),
        (provider, body) => inOrder(usable, parseGifResults(provider, body)),
        [],
      );
    });
  }

  /** Download a chosen GIF as an `image/gif` File ready for `sendMedia`. */
  download(gif: GifResult): Observable<File> {
    return from(fetch(gif.url)).pipe(
      switchMap((res) =>
        res.ok
          ? from(res.blob())
          : throwError(() => new Error(`GIF download failed (${res.status})`)),
      ),
      switchMap((blob) => of(toGifFile(blob, gif))),
    );
  }

  /**
   * Fetch a preview GIF's bytes and bind them as a `blob:` object URL: the CSP forbids a
   * remote `<img src>` (tracking-pixel guard), so previews are fetched over `connect-src` and
   * typed only with a display-safe media type. The caller must revoke the returned URL.
   */
  fetchPreview(url: string): Observable<string> {
    return from(fetch(url)).pipe(
      switchMap((res) =>
        res.ok
          ? from(res.blob())
          : throwError(() => new Error(`GIF preview failed (${res.status})`)),
      ),
      switchMap((blob) =>
        of(
          URL.createObjectURL(
            new Blob([blob], { type: displaySafeMime(blob.type) }),
          ),
        ),
      ),
    );
  }

  /** Fetch and parse one answer of the active provider; `unconfigured` without a key. */
  private request<T>(
    url: (provider: GifProviderId, apiKey: string) => string,
    parse: (provider: GifProviderId, body: unknown) => T,
    unconfigured: T,
  ): Observable<T> {
    return defer(() => {
      const apiKey = this.settings.apiKey().trim();
      if (!apiKey) {
        return of(unconfigured);
      }
      const provider = this.settings.provider();
      return from(fetch(url(provider, apiKey))).pipe(
        switchMap((res) =>
          res.ok
            ? from(res.json())
            : throwError(() => new Error(`GIF request failed (${res.status})`)),
        ),
        map((body) => parse(provider, body)),
      );
    });
  }
}

function inOrder(
  ids: readonly string[],
  gifs: readonly GifResult[],
): GifResult[] {
  const byId = new Map(gifs.map((gif) => [gif.id, gif]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * Wrap bytes in a named `image/gif` File; the forced type makes the media pipeline classify
 * it as an image regardless of the CDN's headers.
 */
function toGifFile(blob: Blob, gif: GifResult): File {
  return new File([blob], filenameFor(gif), { type: 'image/gif' });
}

/** A safe, human-ish filename from the GIF description (falls back to "gif"). */
function filenameFor(gif: GifResult): string {
  const slug = gif.description
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${slug || 'gif'}.gif`;
}
