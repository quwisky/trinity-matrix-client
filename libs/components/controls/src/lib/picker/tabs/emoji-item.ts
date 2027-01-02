import {
  type TrnEmojiEntry,
  type TrnPick,
  type TrnPickerImage,
  type TrnSkinTone,
  withSkinTone,
} from '../trn-picker.model';

/** What a cell of the emoji tab shows, and what choosing it reports. */
export interface EmojiItem<I extends TrnPickerImage> {
  /** Unique within a section. */
  readonly key: string;
  readonly label: string;
  /** For the name strip; empty for an image that has only a shortcode. */
  readonly name: string;
  readonly code: string;
  /** The emoji in all six tones, or empty. */
  readonly tones: readonly string[];
  readonly pick: TrnPick<I, never>;
}

export function emojiItem<I extends TrnPickerImage>(
  entry: TrnEmojiEntry,
  native: string,
): EmojiItem<I> {
  const colons = `:${entry.id}:`;
  return {
    key: entry.native,
    label: entry.name,
    name: entry.name,
    code: colons,
    tones: entry.tones.length ? [entry.native, ...entry.tones] : [],
    pick: { kind: 'emoji', native, id: entry.id, colons },
  };
}

/** The one skin tone an emoji is written in, if any. */
export function toneIn(native: string): TrnSkinTone | null {
  const [tone, otherTone] = new Set(native.match(/[\u{1F3FB}-\u{1F3FF}]/gu));
  return tone && !otherTone
    ? ((tone.codePointAt(0)! - 0x1f3fa) as TrnSkinTone)
    : null;
}

export function emojiItemsIn<I extends TrnPickerImage>(
  tone: TrnSkinTone,
  entries: readonly TrnEmojiEntry[],
): readonly EmojiItem<I>[] {
  return entries.map((entry) => emojiItem(entry, withSkinTone(entry, tone)));
}

export function imageItem<I extends TrnPickerImage>(image: I): EmojiItem<I> {
  const code = `:${image.shortcode}:`;
  return {
    key: code,
    label: code,
    name: image.body,
    code,
    tones: [],
    pick: { kind: 'image', from: 'emoji', image },
  };
}
