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
}

export function withSkinTone(entry: TrnEmojiEntry, tone: TrnSkinTone): string {
  return entry.tones[tone - 1] ?? entry.native;
}
