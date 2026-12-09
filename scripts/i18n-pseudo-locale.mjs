// Generates the en-XA pseudo-locale from the English catalogs so a development build shows
// untranslated text, clipped layouts and hard-coded strings. Run before the development
// build (the `i18n-pseudo-locale` Nx target); the output is never committed.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = join(ROOT, 'apps/trinity/src/assets/i18n');
const OUT_DIR = join(ROOT, 'dist/i18n-pseudo');

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const ACCENTED_LOWER = 'ȧƀƈḓḗƒɠħīĵķŀḿƞǿƥɋřşŧŭṽẇẋẏẑ';
const ACCENTED_UPPER = 'ȦƁƇḒḖƑƓĦĪĴĶĿḾȠǾƤɊŘŞŦŬṼẆẊẎẐ';
/** Doubled so translated text runs about a third longer, as German or Finnish does. */
const DOUBLED = 'aeouAEOU';

const ACCENTS = new Map(
  [...LOWER, ...UPPER].map((letter, index) => {
    const accented = [...ACCENTED_LOWER, ...ACCENTED_UPPER][index];
    return [letter, DOUBLED.includes(letter) ? accented + accented : accented];
  }),
);

const accent = (text) =>
  [...text].map((character) => ACCENTS.get(character) ?? character).join('');

/** Index of the `}` that closes the `{` at `start`. */
function closingBrace(message, start) {
  let depth = 0;
  for (let index = start; index < message.length; index += 1) {
    if (message[index] === '{') depth += 1;
    if (message[index] === '}' && --depth === 0) return index;
  }
  return message.length;
}

/** Keeps the argument name and type; only the text of plural/select branches is converted. */
function convertArgument(body) {
  const header = /^[^,]+,\s*(?:plural|selectordinal|select)\s*,/.exec(body);
  if (!header) return body;
  let out = header[0];
  let index = header[0].length;
  while (index < body.length) {
    if (body[index] === '{') {
      const end = closingBrace(body, index);
      out += `{${convert(body.slice(index + 1, end))}}`;
      index = end + 1;
    } else {
      out += body[index];
      index += 1;
    }
  }
  return out;
}

// shortcut: ICU apostrophe quoting ('{') is not understood, upgrade when a message needs it.
function convert(message) {
  let out = '';
  let hasText = false;
  let index = 0;
  while (index < message.length) {
    if (message[index] === '{') {
      const end = closingBrace(message, index);
      out += `{${convertArgument(message.slice(index + 1, end))}}`;
      index = end + 1;
    } else {
      hasText ||= /\S/.test(message[index]);
      out += accent(message[index]);
      index += 1;
    }
  }
  return hasText ? `[${out}]` : out;
}

/** The pseudo-locale form of an ICU message: accented, vowels doubled, bracketed. */
export const pseudo = convert;

function convertTree(value) {
  if (typeof value === 'string') return pseudo(value);
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, convertTree(child)]),
  );
}

/** Writes `<outDir>/<scope>/en-XA.json` for each `<sourceDir>/<scope>/en.json`. */
export function generate({ sourceDir = SOURCE_DIR, outDir = OUT_DIR } = {}) {
  for (const scope of readdirSync(sourceDir)) {
    if (!statSync(join(sourceDir, scope)).isDirectory()) continue;
    const source = JSON.parse(
      readFileSync(join(sourceDir, scope, 'en.json'), 'utf8'),
    );
    mkdirSync(join(outDir, scope), { recursive: true });
    writeFileSync(
      join(outDir, scope, 'en-XA.json'),
      `${JSON.stringify(convertTree(source), null, 2)}\n`,
    );
  }
}

// `--clear` leaves the output empty, so a production build never ships files an earlier
// development build generated.
if (import.meta.main) {
  if (process.argv.includes('--clear')) {
    rmSync(OUT_DIR, { recursive: true, force: true });
    mkdirSync(OUT_DIR, { recursive: true });
  } else {
    generate();
  }
}
