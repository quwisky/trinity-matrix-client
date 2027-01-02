import { searchForms } from '../emoji/emoji-words';
import type { TrnEmojiIndex } from '../emoji/trn-emoji-index.service';
import type { GridSection } from '../grid/grid-layout';
import {
  type TrnEmojiEntry,
  type TrnPickerImage,
  type TrnPickerImageGroup,
  type TrnRecentEmoji,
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

/** How many recent emoji are shown. */
const RECENT_LIMIT = 24;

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
 * The latest emoji that can be shown, then the most used of them first, as MSC4356 suggests.
 * An emoji used in several tones is shown once, in the tone used last. The usual ones when
 * none is left.
 */
export function recentItems<I extends TrnPickerImage>(
  recent: readonly TrnRecentEmoji[],
  images: readonly I[],
  tone: TrnSkinTone,
  index: Pick<TrnEmojiIndex, 'find'>,
): readonly EmojiItem<I>[] {
  const used = new Map<string, { item: EmojiItem<I>; total: number }>();
  for (const { emoji, total } of recent) {
    const item = recentItem(emoji, images, index);
    if (item) {
      const latest = used.get(item.key);
      used.set(item.key, {
        item: latest?.item ?? item,
        total: total + (latest?.total ?? 0),
      });
    }
  }
  if (used.size) {
    return [...used.values()]
      .slice(0, RECENT_LIMIT)
      .sort((left, right) => right.total - left.total)
      .map(({ item }) => item);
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
    const shortcodes = searchForms(image.shortcode);
    // Shortcodes run words together (`blobparty`), so a word may start anywhere in one.
    const words = shortcodes.flatMap((code) =>
      [...code].map((_, start) => code.slice(start)),
    );
    return { item: imageItem(image), shortcodes, words };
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
  return entry && emojiItem(entry, usualSpelling(entry, written));
}

/**
 * The emoji in the tones it was written in. Other apps place variation selectors differently,
 * and reactions are grouped by the exact text.
 */
function usualSpelling(entry: TrnEmojiEntry, written: string): string {
  const [tone, otherTone] = new Set(written.match(/[\u{1F3FB}-\u{1F3FF}]/gu));
  if (!tone) {
    return entry.native;
  }
  if (otherTone) {
    // Two people in different tones: not in our data, and only a heart takes a selector there.
    return written
      .replaceAll('\u{FE0F}', '')
      .replace('\u{2764}', '\u{2764}\u{FE0F}');
  }
  return entry.tones.find((toned) => toned.includes(tone)) ?? entry.native;
}
