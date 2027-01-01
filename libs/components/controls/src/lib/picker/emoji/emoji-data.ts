import type { TrnEmojiEntry, TrnEmojiGroup } from '../trn-picker.model';
import { drawsEmoji, unsupportedVersions } from './emoji-support';
import { wordsOf } from './emoji-words';

/** emojibase group numbers; 2 holds the skin tone and hair parts, which are not emoji to pick. */
const GROUPS: Readonly<Record<number, TrnEmojiGroup>> = {
  0: 'people',
  1: 'people',
  3: 'nature',
  4: 'foods',
  5: 'places',
  6: 'activity',
  7: 'objects',
  8: 'symbols',
  9: 'flags',
};

/** The languages with their own data, next to English. */
const TRANSLATIONS: Readonly<
  Record<string, () => Promise<typeof import('emojibase-data/hu/compact.json')>>
> = {
  hu: () => import('emojibase-data/hu/compact.json'),
};

/** Older versions are drawn by every system Trinity runs on. */
const FIRST_PROBED_VERSION = 14;

/** Loads the data files and joins them, without the emoji this system cannot draw. */
export async function loadEmojiEntries(
  language: string,
): Promise<readonly TrnEmojiEntry[]> {
  const [english, translated, iamcal, versions] = await Promise.all([
    import('emojibase-data/en/compact.json'),
    TRANSLATIONS[language]?.(),
    import('emojibase-data/en/shortcodes/iamcal.json'),
    import('emojibase-data/versions/emoji.json'),
  ]);
  const translations = new Map(
    translated?.default.map((emoji) => [emoji.hexcode, emoji]),
  );
  const versionOf = new Map<string, number>();
  const samples = new Map<number, string>();
  for (const [key, hexcodes] of Object.entries(versions.default)) {
    const version = Number(key);
    for (const hexcode of hexcodes) {
      versionOf.set(hexcode, version);
      // A single character where the version has one; 15.1 only has joined sequences.
      const joined = hexcode.includes('-');
      if (
        version >= FIRST_PROBED_VERSION &&
        !(joined && samples.has(version))
      ) {
        const codes = hexcode.split('-').map((code) => parseInt(code, 16));
        samples.set(version, String.fromCodePoint(...codes));
      }
    }
  }
  const unsupported = unsupportedVersions(samples, drawsEmoji);

  return english.default
    .filter((emoji) => !unsupported.has(versionOf.get(emoji.hexcode) ?? 0))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .flatMap((emoji) => {
      const group = GROUPS[emoji.group ?? -1];
      if (!group) return [];
      const local = translations.get(emoji.hexcode);
      const shortcodes = [
        iamcal.default[emoji.hexcode] ?? fromName(emoji.label),
      ].flat();
      const text = [
        local?.label,
        ...(local?.tags ?? []),
        emoji.label,
        ...(emoji.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      const skins = (emoji.skins ?? []).map((skin) => skin.unicode);
      return {
        native: emoji.unicode,
        id: shortcodes[0],
        shortcodes,
        name: local?.label ?? emoji.label,
        words: [...new Set(wordsOf(text))],
        group,
        // Listed from light to dark.
        tones: skins.filter((skin) => !hasMixedTones(skin)),
        mixedTones: skins.filter(hasMixedTones),
      };
    });
}

function hasMixedTones(skin: string): boolean {
  return new Set(skin.match(/[\u{1F3FB}-\u{1F3FF}]/gu)).size > 1;
}

function fromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');
}
