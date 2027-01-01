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
  /** Lower-case words of the names and tags, in the app's language and English. */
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
