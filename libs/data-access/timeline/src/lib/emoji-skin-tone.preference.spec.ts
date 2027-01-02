import { TestBed } from '@angular/core/testing';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
  type PreferenceStorageRequest,
} from '@trinity/runtime/preferences';
import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import {
  EMOJI_SKIN_TONE_PREFERENCE,
  EmojiSkinTonePreference,
} from './emoji-skin-tone.preference';

function setup(stored?: unknown) {
  const writes: PreferenceStorageRequest[] = [];
  const adapter: PreferenceStorageAdapter = {
    read: () =>
      of(
        stored === undefined
          ? { kind: 'missing' as const }
          : { kind: 'found' as const, payload: JSON.stringify(stored) },
      ),
    write: (request) => {
      writes.push(request);
      return of({ kind: 'completed' as const });
    },
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [{ provide: PREFERENCE_STORAGE_ADAPTER, useValue: adapter }],
  });
  return { preference: TestBed.inject(EmojiSkinTonePreference), writes };
}

describe('EMOJI_SKIN_TONE_PREFERENCE', () => {
  it('is a device-local value kept out of the exported configuration', () => {
    expect(EMOJI_SKIN_TONE_PREFERENCE).toMatchObject({
      id: 'conversations.composer.emoji-skin-tone',
      scope: 'installation',
      storage: 'device-preferences',
      export: 'excluded',
      defaultValue: 0,
      persistence: { key: 'trinity.emoji.skin-tone' },
    });
  });

  it('accepts the six tones and rejects anything else', () => {
    const kindOf = (value: unknown) =>
      EMOJI_SKIN_TONE_PREFERENCE.validate(value).kind;

    for (const tone of [0, 1, 2, 3, 4, 5]) {
      expect(kindOf(tone)).toBe('accepted');
    }
    for (const value of [6, -1, 1.5, 'x', '3', null]) {
      expect(kindOf(value)).toBe('rejected');
    }
  });
});

describe('EmojiSkinTonePreference', () => {
  it('has no tone before anything is stored', async () => {
    const { preference } = setup();
    await firstValueFrom(preference.restore());
    expect(preference.tone()).toBe(0);
  });

  it('restores the tone chosen on this device', async () => {
    const { preference } = setup({ version: 1, value: 3 });
    await firstValueFrom(preference.restore());
    expect(preference.tone()).toBe(3);
  });

  it('has no tone when the stored value is not one', async () => {
    const { preference } = setup({ version: 1, value: 6 });
    await firstValueFrom(preference.restore());
    expect(preference.tone()).toBe(0);
  });

  it('remembers a chosen tone under its own key', async () => {
    const { preference, writes } = setup();
    const outcome = await firstValueFrom(preference.remember(5));
    expect(outcome.kind).toBe('completed');
    expect(preference.tone()).toBe(5);
    expect(writes.map((write) => write.key)).toEqual([
      'trinity.emoji.skin-tone',
    ]);
  });
});
