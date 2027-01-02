import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnEmojiIndex, type TrnSkinTone } from '@trinity/components/controls';
import { describe, expect, it } from 'vitest';
import { AddToMyEmojiService } from '../shared/add-to-my-emoji.service';
import { EmojiAutocomplete } from './emoji-autocomplete';

async function autocomplete(tone: TrnSkinTone = 0): Promise<EmojiAutocomplete> {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: AddToMyEmojiService,
        useValue: {
          emoticons: signal(new Map([['smile', 'mxc://hs/smile']])),
        },
      },
    ],
  });
  const index = TestBed.inject(TrnEmojiIndex);
  await index.load();
  return TestBed.runInInjectionContext(
    () => new EmojiAutocomplete(index, signal(tone)),
  );
}

describe('EmojiAutocomplete', () => {
  it('leaves a personal :smile: as text after sync()', async () => {
    expect((await autocomplete()).sync('hi :smile:', 10)).toBeNull();
  });

  it('still converts a Unicode shortcode the personal pack lacks', async () => {
    expect((await autocomplete()).sync('hi :tada:', 9)).toEqual({
      start: 3,
      end: 9,
      insert: '🎉',
    });
  });

  it('uses the chosen skin tone for a typed :shortcode:', async () => {
    const emoji = await autocomplete(3);

    expect(emoji.sync(':+1:', 4)?.insert).toBe('👍🏽');
    expect(emoji.sync(':rocket:', 8)?.insert).toBe('🚀');
  });

  it.each([':rócket', ':ro\u0301cket'])(
    'finds and replaces %s, typed with an accent',
    async (text) => {
      const emoji = await autocomplete();

      emoji.sync(text, text.length);

      expect(emoji.matches()[0].native).toBe('🚀');
      expect(emoji.accept(text, text.length, 0)).toEqual({
        kind: 'replace',
        replacement: { start: 0, end: text.length, insert: '🚀' },
      });
    },
  );

  it('shows and accepts the chosen skin tone in the menu', async () => {
    const emoji = await autocomplete(3);

    emoji.sync(':+1', 3);
    expect(emoji.matches()[0]).toEqual({
      id: '+1',
      native: '👍🏽',
      colons: ':+1:',
    });
    expect(emoji.accept(':+1', 3, 0)).toEqual({
      kind: 'replace',
      replacement: { start: 0, end: 3, insert: '👍🏽' },
    });

    emoji.sync(':rocket', 7);
    expect(emoji.matches()[0].native).toBe('🚀');
  });
});
