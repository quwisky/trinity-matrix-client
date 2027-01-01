import type { TrnEmojiIndex } from '../emoji/trn-emoji-index.service';
import type { GridSection } from '../grid/grid-layout';
import {
  type TrnPickerImage,
  type TrnPickerImageGroup,
  type TrnSkinTone,
  withSkinTone,
} from '../trn-picker.model';
import {
  type EmojiItem,
  emojiItem,
  emojiItemsIn,
  imageItem,
} from './emoji-item';

/** Shown as recent until something has been picked. */
const USUAL_EMOJI = [
  ...['👍', '😀', '😘', '😍', '😆', '😜', '😅', '😂'],
  ...['😱', '😞', '😒', '😩', '😭', '😎', '❤️', '💩'],
];

/** Null without an image or an Add tile to show. */
export function customSection<I extends TrnPickerImage>(
  group: TrnPickerImageGroup<I> | null,
  hasAddTile: boolean,
): GridSection<EmojiItem<I>> | null {
  const canAdd = !!group?.canAdd && hasAddTile;
  if (!group || (group.images.length === 0 && !canAdd)) {
    return null;
  }
  const items = group.images.map((image) => imageItem(image));
  const { title, note } = group;
  return { id: 'custom', title, note, items, trailing: canAdd };
}

/**
 * Recent emoji as other apps may have written them, each once: characters without their
 * variation selector, or the `mxc://` address of an image. The usual ones when none is left.
 */
export function recentItems<I extends TrnPickerImage>(
  recent: readonly string[],
  images: readonly I[],
  tone: TrnSkinTone,
  index: Pick<TrnEmojiIndex, 'find'>,
): readonly EmojiItem<I>[] {
  const items = new Map<string, EmojiItem<I>>();
  for (const written of recent) {
    const item = recentItem(written, images, index);
    if (item && !items.has(item.key)) {
      items.set(item.key, item);
    }
  }
  if (items.size) {
    return [...items.values()];
  }
  const usual = USUAL_EMOJI.flatMap((native) => index.find(native) ?? []);
  return emojiItemsIn(tone, usual);
}

/** The host's images and standard emoji together, best first. */
export function searchItems<I extends TrnPickerImage>(
  query: string,
  images: readonly I[],
  tone: TrnSkinTone,
  index: Pick<TrnEmojiIndex, 'search'>,
): readonly EmojiItem<I>[] {
  const searchable = images.map((image) => {
    const code = image.shortcode.toLowerCase();
    // Shortcodes run words together (`blobparty`), so a word may start anywhere in one.
    const words = [...code].map((_, start) => code.slice(start));
    return { item: imageItem(image), shortcodes: [code], words };
  });
  return index
    .search(query, undefined, searchable)
    .map((found) =>
      'item' in found
        ? found.item
        : emojiItem(found, withSkinTone(found, tone)),
    );
}

function recentItem<I extends TrnPickerImage>(
  written: string,
  images: readonly I[],
  index: Pick<TrnEmojiIndex, 'find'>,
): EmojiItem<I> | null {
  const image = images.find(({ url }) => url === written);
  if (image) {
    return imageItem(image);
  }
  const entry = index.find(written);
  return entry && emojiItem(entry, written);
}
