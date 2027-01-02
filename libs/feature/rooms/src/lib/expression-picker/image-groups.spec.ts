import {
  PERSONAL_IMAGE_PACK_ID,
  type ImagePack,
  type ImagePackImage,
} from '@trinity/data-access/media';
import { describe, expect, it } from 'vitest';
import { ownEmojiGroup, stickerGroups } from './image-groups';

const texts = {
  yours: 'Your stickers',
  allRooms: 'All rooms',
  thisRoom: 'This room',
  unnamed: 'Image pack',
};

const image = (
  shortcode: string,
  ...usage: ImagePackImage['usage']
): ImagePackImage => ({
  shortcode,
  url: `mxc://hs/${shortcode}`,
  body: '',
  mimetype: null,
  width: null,
  height: null,
  info: {},
  usage,
  packId: 'pack',
});
const pack = (
  id: string,
  images: ImagePackImage[],
  more: Partial<ImagePack> = {},
): ImagePack => ({
  id,
  roomId: '!r:hs',
  stateKey: '',
  name: id,
  attribution: null,
  scope: { emoticon: null, sticker: 'room' },
  images,
  ...more,
});
const own = pack(PERSONAL_IMAGE_PACK_ID, [
  image('wave', 'emoticon'),
  image('fox', 'sticker'),
]);
const fun = pack('fun', [image('party', 'sticker'), image('wow', 'emoticon')]);

describe('stickerGroups', () => {
  it('puts the personal pack first and keeps only stickers', () => {
    const groups = stickerGroups([fun, own], texts, true);

    expect(
      groups.map(({ title, note, images, canAdd }) => ({
        title,
        note,
        codes: images.map(({ shortcode }) => shortcode),
        canAdd: !!canAdd,
      })),
    ).toEqual([
      {
        title: 'Your stickers',
        note: 'All rooms',
        codes: ['fox'],
        canAdd: true,
      },
      { title: 'fun', note: 'This room', codes: ['party'], canAdd: false },
    ]);
  });

  it('credits the personal pack like any other', () => {
    const credited = { ...own, attribution: 'By Me' };

    const [group] = stickerGroups([credited], texts, true);

    expect(group.credit).toBe('By Me');
  });

  it('offers an empty personal pack only where images can be added', () => {
    const titles = (canAdd: boolean, packs: ImagePack[]) =>
      stickerGroups(packs, texts, canAdd).map(({ title }) => title);
    const emojiOnly = pack(PERSONAL_IMAGE_PACK_ID, [image('wave', 'emoticon')]);

    expect(titles(true, [fun])).toEqual(['Your stickers', 'fun']);
    expect(titles(true, [emojiOnly, fun])).toEqual(['Your stickers', 'fun']);
    expect(titles(false, [emojiOnly, fun])).toEqual(['fun']);
  });

  it('says where a pack can be used and whom it credits, and names one without a name', () => {
    const [group] = stickerGroups(
      [
        pack('x', [image('party', 'sticker')], {
          name: null,
          attribution: 'By Someone',
          scope: { emoticon: null, sticker: 'account' },
        }),
      ],
      texts,
      false,
    );

    expect(group).toMatchObject({
      title: 'Image pack',
      note: 'All rooms',
      credit: 'By Someone',
    });
  });
});

describe('ownEmojiGroup', () => {
  it('holds the personal pack’s emoji that can be sent by their code', () => {
    const { images } = ownEmojiGroup(
      [
        fun,
        pack(PERSONAL_IMAGE_PACK_ID, [
          image('wave', 'emoticon'),
          image('blob.cat', 'emoticon'),
          image('fox', 'sticker'),
        ]),
      ],
      'Your emoji',
      false,
    );

    expect(images.map(({ shortcode }) => shortcode)).toEqual(['wave']);
  });
});
