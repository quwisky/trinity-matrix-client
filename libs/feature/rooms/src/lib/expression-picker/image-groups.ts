import type { TrnPickerImageGroup } from '@trinity/components/controls';
import {
  PERSONAL_IMAGE_PACK_ID,
  SHORTCODE_PATTERN,
  type ImagePack,
  type ImagePackImage,
} from '@trinity/data-access/media';

type ImageGroup = TrnPickerImageGroup<ImagePackImage>;

export interface StickerTexts {
  readonly yours: string;
  readonly allRooms: string;
  readonly thisRoom: string;
  readonly unnamed: string;
}

/** The personal pack's emoji. */
export function ownEmojiGroup(
  packs: readonly ImagePack[],
  title: string,
  canAdd: boolean,
): ImageGroup {
  const images = ownPackIn(packs)?.images.filter(
    ({ usage, shortcode }) =>
      // Another client's code (`blob.cat`) never matches on send, so it would go out as text.
      usage.includes('emoticon') && SHORTCODE_PATTERN.test(shortcode),
  );
  return { id: PERSONAL_IMAGE_PACK_ID, title, images: images ?? [], canAdd };
}

/** The personal pack's stickers come first, and where images can be added also while empty. */
export function stickerGroups(
  packs: readonly ImagePack[],
  texts: StickerTexts,
  canAdd: boolean,
): readonly ImageGroup[] {
  const own = ownPackIn(packs);
  const ownGroup: ImageGroup = {
    id: PERSONAL_IMAGE_PACK_ID,
    title: texts.yours,
    // In account data: every room, whatever its usage.
    note: texts.allRooms,
    credit: own?.attribution ?? undefined,
    images: own ? stickersIn(own) : [],
    canAdd,
  };
  const others = packs
    .filter((pack) => pack !== own)
    .map((pack): ImageGroup => ({
      id: pack.id,
      title: pack.name ?? texts.unnamed,
      note: pack.scope.sticker === 'account' ? texts.allRooms : texts.thisRoom,
      credit: pack.attribution ?? undefined,
      images: stickersIn(pack),
    }));
  return [ownGroup, ...others].filter(
    (group) => group.images.length > 0 || group.canAdd,
  );
}

/** Every pack's stickers as one list, the personal pack's first. */
export function stickersOwnFirst(
  packs: readonly ImagePack[],
): readonly ImagePackImage[] {
  const own = ownPackIn(packs);
  const others = packs.filter((pack) => pack !== own);
  return [...(own ? [own] : []), ...others].flatMap(stickersIn);
}

/** For a room where the account may not send stickers; the packs' emoji stay. */
export function withoutStickers(
  packs: readonly ImagePack[],
): readonly ImagePack[] {
  return packs.map((pack) => ({
    ...pack,
    images: pack.images.map((image) => ({
      ...image,
      usage: image.usage.filter((usage) => usage !== 'sticker'),
    })),
  }));
}

function ownPackIn(packs: readonly ImagePack[]): ImagePack | undefined {
  return packs.find(({ id }) => id === PERSONAL_IMAGE_PACK_ID);
}

function stickersIn(pack: ImagePack): readonly ImagePackImage[] {
  return pack.images.filter(({ usage }) => usage.includes('sticker'));
}
