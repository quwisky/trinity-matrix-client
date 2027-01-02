import type { TrnEmojiEntry, TrnEmojiGroup } from '../trn-picker.model';
import { drawsEmoji, unsupportedVersions } from './emoji-support';
import { searchForms, wordsOf } from './emoji-words';

/** An emoji in `data/en.json`, in emoji order, as `scripts/gen-emoji-data.mjs` writes it. */
type EnglishRow = [
  native: string,
  name: string,
  tags: string,
  group: TrnEmojiGroup,
  shortcodes: string,
  /** In the lightest tone; empty without tones. */
  lightest: string,
  /** Two people as joined when their tones differ, without the tones; or empty. */
  mixedForm: string,
  /** The emoji version, or 0 for those every system draws. */
  version: number,
];

/** The same emoji in the other files. */
type TranslatedRow = [name: string, tags: string];

const TONES = ['🏻', '🏼', '🏽', '🏾', '🏿'];

/** The languages with their own data, next to English. */
const TRANSLATIONS: Readonly<
  Record<string, () => Promise<{ default: unknown }>>
> = {
  hu: () => import('./data/hu.json'),
};

/** Loads the data files and joins them, without the emoji this system cannot draw. */
export async function loadEmojiEntries(
  language: string,
): Promise<readonly TrnEmojiEntry[]> {
  const [english, translated] = await Promise.all([
    import('./data/en.json'),
    TRANSLATIONS[language]?.(),
  ]);
  const samples = new Map(english.default.samples as [number, string][]);
  const unsupported = unsupportedVersions(samples, drawsEmoji);
  const emoji = english.default.emoji as EnglishRow[];
  const translations = translated?.default as TranslatedRow[] | undefined;

  return emoji.flatMap((row, i) => {
    const [native, name, tags, group, codes, lightest, mixedForm, version] =
      row;
    if (unsupported.has(version)) return [];
    const local = translations?.[i];
    const shortcodes = codes.split(' ');
    const text = [...(local ?? []), name, tags].join(' ');
    const localName = local?.[0] ?? name;
    return {
      native,
      id: shortcodes[0],
      shortcodes,
      name: localName,
      nameForms: searchForms(localName),
      words: [...new Set(searchForms(text).flatMap(wordsOf))],
      group,
      tones: lightest
        ? TONES.map((tone) => lightest.replaceAll(TONES[0], tone))
        : [],
      mixedForm,
    };
  });
}
