// Writes the emoji picker's data files, one per language the app ships, from emojibase-data:
// only what the picker reads, about a quarter of the package's own files. Committed;
// gen-emoji-data.spec.mjs fails when they differ from the installed package.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(ROOT, 'node_modules/emojibase-data');
export const OUT = 'libs/components/controls/src/lib/picker/emoji/data';

/** English is always written: every language is joined to it. */
const TRANSLATIONS = ['hu'];

/** emojibase group numbers; 2 holds the skin tone and hair parts, which are not emoji to pick. */
const GROUPS = {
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

/** Older versions are drawn by every system Trinity runs on, so they are written as 0. */
const FIRST_PROBED_VERSION = 14;

const TONES = ['🏻', '🏼', '🏽', '🏾', '🏿'];

const withoutModifiers = (emoji) =>
  emoji.replace(/\uFE0F|[\u{1F3FB}-\u{1F3FF}]/gu, '');

const isMixed = (skin) =>
  new Set(skin.match(/[\u{1F3FB}-\u{1F3FF}]/gu)).size > 1;

const fromName = (name) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '');

/** The lightest tone, from which the app makes the other four. */
function lightestTone({ unicode, skins = [] }) {
  const even = skins.map((skin) => skin.unicode).filter((s) => !isMixed(s));
  if (!even.length) return '';
  const made = TONES.map((tone) => even[0].replaceAll(TONES[0], tone));
  if (made.join() !== even.join()) {
    throw new Error(`The tones of ${unicode} cannot be made from the first.`);
  }
  return even[0];
}

/** How two people in different tones are joined, without the tones; empty when as in `unicode`. */
function mixedForm({ unicode, skins = [] }) {
  const forms = new Set(
    skins
      .map((skin) => skin.unicode)
      .filter(isMixed)
      .map(withoutModifiers),
  );
  forms.delete(withoutModifiers(unicode));
  if (forms.size > 1) {
    throw new Error(`${unicode} joins two people in more than one way.`);
  }
  return [...forms].join('');
}

/**
 * For each version one emoji to probe with: the last single character, or the first joined
 * sequence where there is none. The last is a hand or a face, in colour in every font; the app
 * takes a grey one, such as 🟰, for a missing glyph.
 */
function samplesOf(hexcodesByVersion) {
  return Object.entries(hexcodesByVersion)
    .filter(([version]) => Number(version) >= FIRST_PROBED_VERSION)
    .map(([version, hexcodes]) => {
      const sample =
        hexcodes.findLast((hexcode) => !hexcode.includes('-')) ?? hexcodes[0];
      const codes = sample.split('-').map((code) => parseInt(code, 16));
      return [Number(version), String.fromCodePoint(...codes)];
    })
    .sort(([a], [b]) => a - b);
}

/** The contents by file name. */
export function renderEmojiData() {
  const read = (path) =>
    JSON.parse(readFileSync(join(SOURCE, `${path}.json`), 'utf8'));
  const shortcodes = read('en/shortcodes/iamcal');
  const versions = read('versions/emoji');
  const versionOf = new Map(
    Object.entries(versions).flatMap(([version, hexcodes]) =>
      hexcodes.map((hexcode) => [hexcode, Number(version)]),
    ),
  );
  const emoji = read('en/compact')
    .filter(({ group }) => GROUPS[group])
    .sort((a, b) => a.order - b.order);

  const english = emoji.map((entry) => {
    const { unicode, hexcode, label, tags = [], group } = entry;
    const version = versionOf.get(hexcode) ?? 0;
    return [
      unicode,
      label,
      tags.join(' '),
      GROUPS[group],
      [shortcodes[hexcode] ?? fromName(label)].flat().join(' '),
      lightestTone(entry),
      mixedForm(entry),
      version >= FIRST_PROBED_VERSION ? version : 0,
    ];
  });

  const translations = TRANSLATIONS.map((language) => {
    const byHexcode = new Map(
      read(`${language}/compact`).map((entry) => [entry.hexcode, entry]),
    );
    const rows = emoji.map(({ hexcode, label }) => {
      const local = byHexcode.get(hexcode);
      return [local?.label ?? label, (local?.tags ?? []).join(' ')];
    });
    return [`${language}.json`, `${render(rows)}\n`];
  });

  const samples = JSON.stringify(samplesOf(versions));
  return Object.fromEntries([
    ['en.json', `{"samples":${samples},"emoji":${render(english)}}\n`],
    ...translations,
  ]);
}

/** One emoji per line, so that an update can be read as a diff. */
function render(rows) {
  return `[\n${rows.map((row) => JSON.stringify(row)).join(',\n')}\n]`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(join(ROOT, OUT), { recursive: true });
  for (const [name, contents] of Object.entries(renderEmojiData())) {
    writeFileSync(join(ROOT, OUT, name), contents);
  }
}
