import type { TrnEmojiIndex } from '@trinity/components/controls';
import type { ImagePack, ImagePackImage } from '@trinity/data-access/media';
import { stickersOwnFirst } from '../../expression-picker/image-groups';

const MAX_SUGGESTIONS = 5;
const MIN_WORD_LENGTH = 3;

/**
 * The stickers that share a word with the emoji that `text` consists of. None when it is
 * anything but one emoji, and none until the index has loaded; a signal read re-runs the caller.
 */
export function stickerMatches(
  text: string,
  packs: readonly ImagePack[],
  index: TrnEmojiIndex,
): readonly ImagePackImage[] {
  const emoji = index.find(text.trim());
  if (!emoji) return [];
  const emojiWords = new Set(
    significantWords([...emoji.shortcodes, ...emoji.words].join(' ')),
  );
  return stickersOwnFirst(packs)
    .filter(({ shortcode, body }) =>
      significantWords(`${shortcode} ${body}`).some((word) =>
        emojiWords.has(word),
      ),
    )
    .slice(0, MAX_SUGGESTIONS);
}

function significantWords(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= MIN_WORD_LENGTH);
}
