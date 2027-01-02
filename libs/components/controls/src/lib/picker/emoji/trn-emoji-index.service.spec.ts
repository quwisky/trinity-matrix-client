import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LocaleService } from '@trinity/runtime/i18n';
import english from 'emojibase-data/en/compact.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withSkinTone } from '../trn-picker.model';
import * as data from './emoji-data';
import { TrnEmojiIndex } from './trn-emoji-index.service';

vi.mock('./emoji-data', async (importOriginal) => {
  const actual = await importOriginal<typeof data>();
  return { loadEmojiEntries: vi.fn(actual.loadEmojiEntries) };
});

describe('TrnEmojiIndex', () => {
  const load = vi.mocked(data.loadEmojiEntries);
  afterEach(() => vi.restoreAllMocks());

  const create = (language = 'en') => {
    const current = signal(language);
    TestBed.configureTestingModule({
      providers: [{ provide: LocaleService, useValue: { language: current } }],
    });
    return { index: TestBed.inject(TrnEmojiIndex), language: current };
  };

  const index = async (language = 'en') => {
    const { index } = create(language);
    await index.load();
    return index;
  };

  it('answers empty until the data has loaded, then re-answers', async () => {
    const { index: lazy } = create();

    expect(lazy.loaded()).toBe(false);
    expect(lazy.entries()).toEqual([]);
    expect(lazy.search('rocket')).toEqual([]);
    expect(lazy.suggest('rocket')).toEqual([]);
    expect(lazy.nativeFor('rocket')).toBeNull();
    expect(lazy.find('🚀')).toBeNull();

    await lazy.load();

    expect(lazy.loaded()).toBe(true);
    expect(lazy.suggest('rocket').length).toBeGreaterThan(0);
    expect(lazy.nativeFor('rocket')).toBe('🚀');
  });

  it('starts loading on the first lookup', async () => {
    const { index: lazy } = create();

    lazy.nativeFor('rocket');

    await expect.poll(() => lazy.loaded()).toBe(true);
  });

  it.each([
    ['rocket', '🚀'],
    ['+1', '👍'],
    ['thumbsup', '👍'],
    ['tada', '🎉'],
    ['heart', '❤️'],
    ['female-technologist', '👩‍💻'],
    ['rainbow-flag', '🏳️‍🌈'],
  ])('keeps the shortcode %s', async (code, native) => {
    expect((await index()).nativeFor(code)).toBe(native);
  });

  it('returns null for a shortcode that names nothing', async () => {
    expect((await index()).nativeFor('definitely-not-an-emoji')).toBeNull();
  });

  it('suggests completions with their colon form', async () => {
    expect((await index()).suggest('rocket')[0]).toEqual({
      id: 'rocket',
      native: '🚀',
      colons: ':rocket:',
    });
  });

  it('caps suggestions at 8 unless told otherwise', async () => {
    const loaded = await index();

    expect(loaded.suggest('a')).toHaveLength(8);
    expect(loaded.suggest('a', 3)).toHaveLength(3);
    expect(loaded.search('a').length).toBeGreaterThan(8);
  });

  it('answers an empty query with nothing', async () => {
    expect((await index()).search('  ')).toEqual([]);
  });

  it('ranks an exact shortcode, then a shortcode start, then a word start, then anywhere', async () => {
    const loaded = await index();
    const hearts = loaded.search('Heart').map((e) => e.id);
    const art = loaded.search('art').map((e) => e.id);

    expect(hearts[0]).toBe('heart');
    expect(hearts.indexOf('heart_eyes')).toBeLessThan(
      hearts.indexOf('sparkling_heart'),
    );
    expect(art[0]).toBe('art');
    expect(art.indexOf('male-artist')).toBeLessThan(art.indexOf('heart'));
  });

  it.each([
    ['hu', 'rakéta', '🚀'],
    ['hu', 'raketa', '🚀'],
    ['hu', 'kutya', '🐕'],
    ['hu', 'szív', '🫀'],
    ['hu', ' Piros szív ', '❤️'],
    ['en', 'red heart', '❤️'],
  ])(
    'puts the emoji named exactly as typed first: %s %s',
    async (language, name, native) => {
      expect((await index(language)).search(name)[0].native).toBe(native);
    },
  );

  it('reads any space between the words of an exact name', async () => {
    const loaded = await index();
    const codeStarts = { shortcodes: ['redder', 'hearts'], words: [] };

    for (const typed of ['red heart', ' red \t heart ']) {
      expect(loaded.search(typed, 1, [codeStarts])).toEqual([
        loaded.find('❤️'),
      ]);
    }
  });

  it('puts an exact shortcode before an exact name, and that before a shortcode start', async () => {
    const loaded = await index('hu');
    const exactCode = { shortcodes: ['raketa'], words: ['raketa'] };
    const codeStart = { shortcodes: ['raketak'], words: ['raketak'] };

    const found = loaded.search('raketa', 3, [codeStart, exactCode]);

    expect(found).toEqual([exactCode, loaded.find('🚀'), codeStart]);
  });

  it('needs every typed word', async () => {
    const names = (await index()).search('red heart').map((e) => e.native);

    expect(names).toContain('❤️');
    expect(names).not.toContain('🚗');
  });

  it.each([
    ['en', 'upside-down face', '🙃'],
    ['en', 'man: beard', '🧔‍♂️'],
    ['hu', 'férfi: szakáll', '🧔‍♂️'],
  ])('finds a punctuated %s name: %s', async (language, name, native) => {
    const found = (await index(language)).search(name);

    expect(found.map((e) => e.native)).toContain(native);
  });

  it('finds nothing for punctuation alone', async () => {
    expect((await index()).search('?!')).toEqual([]);
  });

  // Only punctuated names can differ from their words. Searching all of them takes a second here,
  // and several on a busy CI machine.
  it.each(['en', 'hu'])(
    'finds every emoji with a punctuated %s name by that name',
    async (language) => {
      const loaded = await index(language);
      const punctuated = loaded
        .entries()
        .filter((e) => /[^\p{L}\p{N} ]/u.test(e.name));

      const missed = punctuated
        .filter((e) => !loaded.search(e.name.toLowerCase()).includes(e))
        .map((e) => e.name);

      expect(punctuated.length).toBeGreaterThan(300);
      expect(missed).toEqual([]);
    },
    30_000,
  );

  it('finds Hungarian and English words in Hungarian', async () => {
    const hu = await index('hu');

    expect(hu.search('születésnap').map((e) => e.native)).toContain('🎉');
    expect(hu.search('woohoo').map((e) => e.native)).toContain('🎉');
  });

  it.each([
    ['raketa', 'rakéta', '🚀'],
    ['sziv', 'szív', '❤️'],
    ['oromkonny', 'ÖRÖMKÖNNY', '😂'],
    ['nevetes', 'nevetés', '😀'],
  ])(
    'finds the same for %s as for %s in Hungarian',
    async (plain, accented, native) => {
      const hu = await index('hu');
      const found = hu.search(plain);

      expect(found.map((e) => e.native)).toContain(native);
      expect(new Set(hu.search(accented))).toEqual(new Set(found));
      // As some keyboards send it: the letter, then its accent.
      expect(hu.search(accented.normalize('NFD'))).toEqual(hu.search(accented));
    },
  );

  it.each([
    ['ágy', '🛏️'],
    ['hús', '🍖'],
    ['répa', '🥕'],
    ['vér', '🧛'],
  ])(
    'puts what holds %s with its accents before its lookalikes',
    async (word, native) => {
      const hu = await index('hu');

      expect(hu.search(word)[0].native).toBe(native);
      expect(hu.suggest(word)[0].native).toBe(native);
    },
  );

  it('finds an English word by typing accents it does not have', async () => {
    const found = (await index()).search('róckét').map((e) => e.native);

    expect(found).toContain('🚀');
  });

  it('reloads in the new language and keeps the old entries meanwhile', async () => {
    const { index: loaded, language } = create();
    await loaded.load();
    const english = loaded.find('🎉')?.name;

    language.set('hu');
    TestBed.tick();

    expect(loaded.find('🎉')?.name).toBe(english);
    await expect.poll(() => loaded.find('🎉')?.name).not.toBe(english);
  });

  it('tries again on the next lookup after a failed load', async () => {
    const { index: lazy } = create();
    load.mockRejectedValueOnce(new Error('offline'));

    await expect(lazy.load()).rejects.toThrow('offline');
    expect(lazy.loaded()).toBe(false);
    lazy.nativeFor('rocket');

    await expect.poll(() => lazy.loaded()).toBe(true);
  });

  it('has English names until the next lookup can load the language', async () => {
    const { index: lazy } = create('hu');
    load.mockRejectedValueOnce(new Error('offline'));

    await expect(lazy.load()).rejects.toThrow('offline');
    expect(lazy.entries().length).toBeGreaterThan(0);
    load.mockRejectedValueOnce(new Error('offline'));
    await expect(lazy.load()).rejects.toThrow('offline');
    expect(load.mock.calls).toEqual([['hu'], ['en'], ['hu']]);

    expect(lazy.find('🎉')?.name).toBe('party popper');
    await expect.poll(() => lazy.find('🎉')?.name).toBe('partikellékek');
  });

  it('leaves no uncaught error when nobody waits for a failed load', async () => {
    const uncaught = vi.fn();
    process.on('unhandledRejection', uncaught);
    const { index: lazy } = create();
    load.mockRejectedValueOnce(new Error('offline'));

    lazy.nativeFor('rocket');
    await new Promise((resolve) => setTimeout(resolve));

    process.off('unhandledRejection', uncaught);
    expect(uncaught).not.toHaveBeenCalled();
  });

  it('tries a failed language reload again on the next lookup', async () => {
    const { index: loaded, language } = create();
    await loaded.load();
    const english = loaded.find('🎉')?.name;
    load.mockRejectedValueOnce(new Error('offline'));

    language.set('hu');
    // Let the reload on language change fail first, so only the lookup below can retry.
    TestBed.tick();
    await expect(loaded.load()).rejects.toThrow('offline');

    // This lookup still answers in English, and starts the retry.
    expect(loaded.find('🎉')?.name).toBe(english);
    await expect.poll(() => loaded.find('🎉')?.name).not.toBe(english);
  });

  it.each(['answers', 'fails'])(
    'keeps the last language when an earlier load %s late',
    async (outcome) => {
      const { index: loaded, language } = create();
      let settle = () => {};
      load.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settle = () =>
            outcome === 'fails' ? reject(new Error('late')) : resolve([]);
        }),
      );
      const first = loaded.load();

      language.set('hu');
      await loaded.load();
      const hungarian = loaded.find('🎉')?.name;
      settle();
      await first;

      expect(loaded.find('🎉')?.name).toBe(hungarian);
      expect(hungarian).not.toBe('party popper');
    },
  );

  it('finds an emoji without its variation selector and with a tone', async () => {
    const loaded = await index();

    expect(loaded.find('❤')?.id).toBe('heart');
    expect(loaded.find('👍🏽')?.id).toBe('+1');
    expect(loaded.find('👩🏽‍💻')?.id).toBe('female-technologist');
    expect(loaded.find('🏳️‍🌈')?.id).toBe('rainbow-flag');
    expect(loaded.find('rocket')).toBeNull();
    expect(loaded.find('mxc://hs/party')).toBeNull();
  });

  it.each([
    ['🫱🏻‍🫲🏼', '🤝'],
    ['👩🏻‍🤝‍👨🏼', '👫'],
    ['🧑🏻‍❤️‍💋‍🧑🏼', '💏'],
  ])('finds %s, two people in different tones', async (mixed, native) => {
    expect((await index()).find(mixed)?.native).toBe(native);
  });

  it('finds nothing for a skin tone on its own', async () => {
    expect((await index()).find('🏽')).toBeNull();
  });

  it('finds every emoji by each of its skins', async () => {
    const loaded = await index();

    const missed = english.flatMap(({ unicode, skins = [] }) =>
      skins.filter((skin) => loaded.find(skin.unicode)?.native !== unicode),
    );

    expect(missed).toEqual([]);
  });

  it('gives a two-person emoji the same tone for both', async () => {
    const handshake = (await index()).find('🤝')!;

    expect(withSkinTone(handshake, 3)).toBe('🤝🏽');
    expect(withSkinTone(handshake, 0)).toBe('🤝');
    expect(withSkinTone({ ...handshake, tones: [] }, 3)).toBe('🤝');
  });
});
