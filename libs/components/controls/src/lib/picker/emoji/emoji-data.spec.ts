import versions from 'emojibase-data/versions/emoji.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEmojiEntries } from './emoji-data';

describe('loadEmojiEntries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const find = async (language: string, native: string) =>
    (await loadEmojiEntries(language)).find((e) => e.native === native);

  it('joins names, tags and shortcodes', async () => {
    expect(await find('en', '👍')).toMatchObject({
      id: '+1',
      shortcodes: ['+1', 'thumbsup'],
      name: 'thumbs up',
      group: 'people',
      tones: ['👍🏻', '👍🏼', '👍🏽', '👍🏾', '👍🏿'],
    });
  });

  it('names an emoji in the app language and keeps English words', async () => {
    const party = await find('hu', '🎉');

    expect(party?.name).not.toBe('party popper');
    expect(party?.words).toEqual(
      expect.arrayContaining(['szuletesnap', 'woohoo', 'party']),
    );
  });

  it.each(['en-XA', 'de'])('uses English for %s', async (language) => {
    expect((await find(language, '🎉'))?.name).toBe('party popper');
  });

  it('takes the tones that colour everyone alike', async () => {
    const entries = await loadEmojiEntries('en');

    expect(entries.find((e) => e.native === '👯‍♂️')?.tones).toEqual([
      '👯🏻‍♂️',
      '👯🏼‍♂️',
      '👯🏽‍♂️',
      '👯🏾‍♂️',
      '👯🏿‍♂️',
    ]);
    expect(new Set(entries.map((e) => e.tones.length))).toEqual(
      new Set([0, 5]),
    );
  });

  it('makes a shortcode from the English name where iamcal has none', async () => {
    const pickle = (await loadEmojiEntries('hu')).find(
      (e) => e.id === 'pickle',
    );

    expect(pickle?.shortcodes).toEqual(['pickle']);
  });

  it('lists the eight groups in emoji order, without skin tone parts', async () => {
    const entries = await loadEmojiEntries('en');

    expect([...new Set(entries.map((e) => e.group))]).toEqual([
      'people',
      'nature',
      'foods',
      'places',
      'activity',
      'objects',
      'symbols',
      'flags',
    ]);
    expect(entries.map((e) => e.native)).not.toContain('🏽');
  });

  /** A system that draws as told: black ink for a missing glyph, a wide sample for loose pieces. */
  const stubCanvas = (
    coloured: (text: string) => boolean,
    width: (text: string) => number,
  ) => {
    let drawn = '';
    const context = {
      clearRect: () => undefined,
      fillText: (text: string) => (drawn = text),
      measureText: (text: string) => ({ width: width(text) }),
      getImageData: () => ({
        data: coloured(drawn) ? [255, 200, 0, 255] : [0, 0, 0, 255],
      }),
    };
    vi.stubGlobal('CanvasRenderingContext2D', class {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
  };

  const natives = async () =>
    (await loadEmojiEntries('en')).map((e) => e.native);

  it('leaves out the versions this system draws without colour', async () => {
    stubCanvas(
      (text) =>
        text === '😀' ||
        versions['14'].includes(
          text.codePointAt(0)?.toString(16).toUpperCase() ?? '',
        ),
      () => 16,
    );

    const found = await natives();

    expect(found).toContain('🫠'); // 14.0
    expect(found).not.toContain('🩷'); // 15.0
  });

  it('leaves out 15.1 alone when its joined emoji fall apart', async () => {
    const joined = versions['15.1']
      .filter((hexcode) => hexcode.includes('-'))
      .map((hexcode) =>
        String.fromCodePoint(
          ...hexcode.split('-').map((part) => parseInt(part, 16)),
        ),
      );
    stubCanvas(
      () => true,
      (text) => (joined.includes(text) ? 48 : 16),
    );

    const found = await natives();

    expect(found).not.toContain('🙂‍↔️'); // 15.1
    expect(found).toContain('🩷'); // 15.0
    expect(found).toContain('🫩'); // 16.0
  });

  it('keeps 15.1 when its joined sample is one grey glyph', async () => {
    stubCanvas(
      (text) => !text.includes('\u200D'),
      () => 16,
    );

    expect(await natives()).toContain('🙂‍↔️'); // 15.1
  });

  it('hides nothing when drawing cannot be tested', async () => {
    stubCanvas(
      () => false,
      () => 16,
    );

    expect(await natives()).toContain('🙂‍↔️');
  });
});
