import { computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnEmojiIndex } from '@trinity/components/controls';
import {
  PERSONAL_IMAGE_PACK_ID,
  type ImagePack,
  type ImagePackImage,
} from '@trinity/data-access/media';
import { describe, expect, it } from 'vitest';
import { stickerMatches } from './sticker-matches';

const image = (
  shortcode: string,
  body = '',
  usage: ImagePackImage['usage'] = ['sticker'],
): ImagePackImage => ({
  shortcode,
  url: `mxc://hs/${shortcode}`,
  body,
  mimetype: null,
  width: null,
  height: null,
  info: {},
  usage,
  packId: 'pack',
});
const pack = (id: string, ...images: ImagePackImage[]): ImagePack => ({
  id,
  roomId: '!r:hs',
  stateKey: '',
  name: id,
  attribution: null,
  scope: { emoticon: null, sticker: 'room' },
  images,
});

describe('stickerMatches', () => {
  async function codesFor(text: string, ...packs: ImagePack[]) {
    const index = TestBed.inject(TrnEmojiIndex);
    await index.load();
    return stickerMatches(text, packs, index).map(({ shortcode }) => shortcode);
  }

  it.each(['🎉', ' 🎉 '])(
    'finds stickers by their shortcode and description for "%s"',
    async (text) => {
      const fun = pack(
        'fun',
        image('blob_party'),
        image('blob', 'Tada!'),
        image('fox', 'A fox'),
      );

      expect(await codesFor(text, fun)).toEqual(['blob_party', 'blob']);
    },
  );

  it.each(['🎉🎉', 'hi 🎉', ':)', 'party', ''])(
    'finds none for "%s"',
    async (text) => {
      expect(await codesFor(text, pack('fun', image('party')))).toEqual([]);
    },
  );

  it.each(['cat-party', 'cat.party', 'Cat_PARTY'])(
    'reads the words in the shortcode %s',
    async (shortcode) => {
      expect(await codesFor('🎉', pack('fun', image(shortcode)))).toEqual([
        shortcode,
      ]);
    },
  );

  it.each(['piñata', 'pinata', 'PIN\u0303ATA'])(
    'finds %s for its emoji, whose name has an accent',
    async (shortcode) => {
      expect(
        await codesFor('🪅', pack('fun', image('fox', shortcode))),
      ).toEqual(['fox']);
    },
  );

  it('compares whole words of three letters or more', async () => {
    // "partying" only starts with a word of 🎉; "ok" is a word of 👌, but too short.
    expect(await codesFor('🎉', pack('fun', image('partying')))).toEqual([]);
    expect(await codesFor('👌', pack('fun', image('ok')))).toEqual([]);
  });

  it('ignores filler words', async () => {
    // "face with tears of joy"
    expect(await codesFor('😂', pack('fun', image('cat_with_hat')))).toEqual(
      [],
    );
    expect(await codesFor('😂', pack('fun', image('cat_with_joy')))).toEqual([
      'cat_with_joy',
    ]);
  });

  it('ignores the skin tone', async () => {
    const fun = pack('fun', image('thumbs_cat'));

    expect(await codesFor('👍', fun)).toEqual(['thumbs_cat']);
    expect(await codesFor('👍🏽', fun)).toEqual(['thumbs_cat']);
  });

  it('offers at most five, the own pack first', async () => {
    const numbered = (name: string, count: number) =>
      Array.from({ length: count }, (_, i) => image(`party_${name}${i}`));
    const room = pack('room', ...numbered('room', 4));
    const own = pack(PERSONAL_IMAGE_PACK_ID, ...numbered('own', 3));

    expect(await codesFor('🎉', room, own)).toEqual([
      'party_own0',
      'party_own1',
      'party_own2',
      'party_room0',
      'party_room1',
    ]);
  });

  it('leaves out images that are not stickers', async () => {
    const fun = pack('fun', image('party', '', ['emoticon']));

    expect(await codesFor('🎉', fun)).toEqual([]);
  });

  it('answers again once the emoji data has loaded', async () => {
    const index = TestBed.inject(TrnEmojiIndex);
    const packs = [pack('fun', image('party'))];
    const matches = computed(() => stickerMatches('🎉', packs, index));

    expect(matches()).toEqual([]);

    await index.load();

    expect(matches()).toHaveLength(1);
  });
});
