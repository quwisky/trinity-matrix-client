import type { Signal } from '@angular/core';
import type { Observable } from 'rxjs';

/** 0 is the default yellow; 1 to 5 run from light to dark. */
export type TrnSkinTone = 0 | 1 | 2 | 3 | 4 | 5;

export type TrnEmojiGroup =
  | 'people'
  | 'nature'
  | 'foods'
  | 'activity'
  | 'places'
  | 'objects'
  | 'symbols'
  | 'flags';

export interface TrnEmojiEntry {
  readonly native: string;
  /** The first iamcal shortcode. */
  readonly id: string;
  readonly shortcodes: readonly string[];
  /** In the app's language. */
  readonly name: string;
  /** The name in lower case, with its accents and without. */
  readonly nameForms: readonly string[];
  /**
   * Words of the names and tags, in the app's language and English, in lower case, with their
   * accents and without.
   */
  readonly words: readonly string[];
  readonly group: TrnEmojiGroup;
  /** Empty, or five: light to dark. */
  readonly tones: readonly string[];
  /**
   * Two people as joined when their tones differ, without the tones; or empty. Known when it
   * is written, not offered.
   */
  readonly mixedForm: string;
}

/** One `:shortcode` completion, as the autocomplete and its suggestion list read it. */
export interface TrnEmojiSuggestion {
  readonly id: string;
  readonly native: string;
  /** Shortcode form, e.g. `:+1:`. */
  readonly colons: string;
}

export interface TrnPickerImage {
  readonly url: string;
  readonly shortcode: string;
  readonly body: string;
}

/** A character, or the `mxc://` address of an image, and how often it was used. */
export interface TrnRecentEmoji {
  readonly emoji: string;
  readonly total: number;
}

export interface TrnPickerImageGroup<I extends TrnPickerImage> {
  /** Unique among the groups given together. */
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  readonly credit?: string;
  readonly images: readonly I[];
  /** Ends the group with the host's Add tile. */
  readonly canAdd?: boolean;
}

export interface TrnGif {
  readonly id: string;
  /** Names the GIF for screen readers. */
  readonly description: string;
  readonly previewUrl: string;
  readonly previewWidth: number;
  readonly previewHeight: number;
}

export type TrnGifList =
  | { readonly kind: 'trending' | 'favourites' | 'recent' }
  | { readonly kind: 'search'; readonly query: string };

export interface TrnGifPage<G extends TrnGif> {
  readonly items: readonly G[];
  /** Cursor for the following page, or null on the last one. */
  readonly next: string | null;
}

export interface TrnGifCategory {
  /** The search this category stands for. */
  readonly term: string;
  readonly previewUrl: string | null;
}

/** Where the GIF tab gets its GIFs. It asks nothing until the tab is shown. */
export interface TrnGifSource<G extends TrnGif> {
  readonly searchLabel: Signal<string>;
  readonly attribution: Signal<string>;
  readonly favouriteIds: Signal<ReadonlySet<string>>;
  /**
   * Cold. A null cursor opens the list anew. Ends without a page when the host hides the
   * picker, which asks again once `shown` changes.
   */
  page(list: TrnGifList, cursor: string | null): Observable<TrnGifPage<G>>;
  categories(): Observable<readonly TrnGifCategory[]>;
  toggleFavourite(gif: G): void;
}

export type TrnPickerTab = 'emoji' | 'sticker' | 'gif';

export type TrnPick<I, G> =
  | {
      readonly kind: 'emoji';
      readonly native: string;
      readonly id: string;
      readonly colons: string;
    }
  | {
      readonly kind: 'image';
      readonly from: 'emoji' | 'sticker';
      readonly image: I;
    }
  | { readonly kind: 'gif'; readonly gif: G };

export function withSkinTone(entry: TrnEmojiEntry, tone: TrnSkinTone): string {
  return entry.tones[tone - 1] ?? entry.native;
}
