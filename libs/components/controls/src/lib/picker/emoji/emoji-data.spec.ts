import versions from 'emojibase-data/versions/emoji.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEmojiEntries } from './emoji-data';

describe('loadEmojiEntries', () => {
  afterEach(() => vi.unstubAllGlobals());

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
      expect.arrayContaining(['születésnap', 'woohoo', 'party']),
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

  it('leaves out the versions this system draws without colour', async () => {
    let char = '';
    const context = {
      clearRect: () => undefined,
      fillText: (text: string) => (char = text),
      // Draws 😀 and Unicode 14 in colour, and everything else as tofu.
      getImageData: () => ({
        data:
          char === '😀' ||
          versions['14'].includes(
            char.codePointAt(0)?.toString(16).toUpperCase() ?? '',
          )
            ? [255, 200, 0, 255]
            : [0, 0, 0, 255],
      }),
    };
    vi.stubGlobal('CanvasRenderingContext2D', class {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );

    const natives = (await loadEmojiEntries('en')).map((e) => e.native);

    expect(natives).toContain('🫠'); // 14.0
    expect(natives).not.toContain('🩷'); // 15.0
  });
});
