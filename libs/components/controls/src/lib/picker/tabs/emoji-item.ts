import type {
  TrnEmojiEntry,
  TrnPick,
  TrnPickerImage,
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

/**
 * Recent emoji as other apps may have written them, each once: characters without their
 * variation selector, or the `mxc://` address of an image. Without an emoji left, it is empty.
 */
export function recentItems<I extends TrnPickerImage>(
  recent: readonly string[],
  images: readonly I[],
  find: (native: string) => TrnEmojiEntry | null,
): readonly EmojiItem<I>[] {
  const items = new Map<string, EmojiItem<I>>();
  for (const written of recent) {
    const item = recentItem(written, images, find);
    if (item && !items.has(item.key)) {
      items.set(item.key, item);
    }
  }
  return [...items.values()];
}

function recentItem<I extends TrnPickerImage>(
  written: string,
  images: readonly I[],
  find: (native: string) => TrnEmojiEntry | null,
): EmojiItem<I> | null {
  const image = images.find(({ url }) => url === written);
  if (image) {
    return imageItem(image);
  }
  const entry = find(written);
  return entry && emojiItem(entry, written);
}
