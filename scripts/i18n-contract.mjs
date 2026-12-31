// Checks community translations against the English catalogs: a translation may only use
// keys and parameters that English defines, and each message must parse as ICU. Also fails
// on an English key that no source uses, and on a text with the app's old name.
// `pnpm run i18n:check` runs it after the keys manager has checked the keys used in code.
import { parse, TYPE } from '@formatjs/icu-messageformat-parser';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const I18N_DIR = join(ROOT, 'apps/trinity/src/assets/i18n');
// The Electron main process has no Transloco: its text is one flat catalogue per language.
const SHELL_I18N_DIR = join(ROOT, 'electron/src/i18n');
const GENERATED = new Set(['en', 'en-XA']);

// Dotted names in TypeScript that begin like a translation scope and are not keys: config
// paths, projection ids and component file names.
const NOT_KEYS = new Set([
  'crypto.devices',
  'crypto.users',
  'crypto.verification-requests',
  'rooms.list',
  'rooms.page.html',
  'rooms.page.scss',
  'rooms.space-children',
  'rooms.spaces',
  'timeline.avatarPresence',
  'timeline.messageWidth',
  'timeline.showMembership',
  'timeline.showProfile',
  'timeline.showRoomChanges',
]);

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The runtime parses with `ignoreTag: true`, so `<b>` is plain text there and here.
const parseMessage = (message) => parse(message, { ignoreTag: true });

function parameters(elements, found = new Set()) {
  for (const element of elements) {
    if (element.type !== TYPE.literal && element.type !== TYPE.pound) {
      found.add(element.value);
    }
    for (const option of Object.values(element.options ?? {})) {
      parameters(option.value, found);
    }
  }
  return found;
}

/** `[key, value]` for every leaf; only plain objects are descended into. */
function flatten(tree, prefix = '') {
  return Object.entries(tree).flatMap(([key, value]) =>
    isPlainObject(value)
      ? flatten(value, `${prefix}${key}.`)
      : [[`${prefix}${key}`, value]],
  );
}

const firstLine = (error) => error.message.split('\n')[0];

/** Problems found in `otherMessages` relative to the English `enMessages`; empty when sound. */
export function checkTranslation(enMessages, otherMessages) {
  const english = new Map(flatten(enMessages));
  const problems = [];
  for (const [key, message] of flatten(otherMessages)) {
    if (typeof message !== 'string') {
      problems.push(`${key}: not a string`);
      continue;
    }
    const source = english.get(key);
    if (typeof source !== 'string') {
      problems.push(`${key}: not in en`);
      continue;
    }
    let allowed;
    try {
      allowed = parameters(parseMessage(source));
    } catch (error) {
      problems.push(
        `${key}: the English message is not valid ICU (${firstLine(error)})`,
      );
      continue;
    }
    let used;
    try {
      used = parameters(parseMessage(message));
    } catch (error) {
      problems.push(`${key}: not valid ICU (${firstLine(error)})`);
      continue;
    }
    const unknown = [...used].filter((name) => !allowed.has(name));
    if (unknown.length > 0) {
      problems.push(
        `${key}: parameter ${unknown.join(', ')} is not in the English message`,
      );
    }
  }
  return problems;
}

/** Keys whose text names the app "Trinity" instead of "Trinity Chat". */
export function oldNames(entries) {
  return entries
    .filter(([, text]) => /Trinity(?! Chat)/.test(text))
    .map(([key]) => key);
}

const oldNameProblems = (file, messages) =>
  oldNames(flatten(messages)).map(
    (key) => `${file}: ${key}: the app's name is "Trinity Chat"`,
  );

function readObject(path) {
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (!isPlainObject(value)) throw new Error('not a JSON object');
  return value;
}

/** ICU and app name problems in each `<scope>/en.json`, then problems in every other `<scope>/<lang>.json` except the generated en-XA. */
export function checkAll(dir = I18N_DIR) {
  return readdirSync(dir)
    .filter((scope) => statSync(join(dir, scope)).isDirectory())
    .flatMap((scope) => checkCatalog(join(dir, scope), scope));
}

/** The same for one folder of `<lang>.json` files; `scope` names it in each problem. */
export function checkCatalog(scopeDir, scope) {
  const problems = [];
  let english;
  try {
    english = readObject(join(scopeDir, 'en.json'));
  } catch (error) {
    problems.push(`${scope}/en.json: ${firstLine(error)}`);
    return problems;
  }
  for (const [key, message] of flatten(english)) {
    try {
      parseMessage(message);
    } catch (error) {
      problems.push(
        `${scope}/en.json: ${key}: not valid ICU (${firstLine(error)})`,
      );
    }
  }
  problems.push(...oldNameProblems(`${scope}/en.json`, english));
  for (const file of readdirSync(scopeDir)) {
    if (!file.endsWith('.json') || GENERATED.has(file.slice(0, -5))) continue;
    try {
      const messages = readObject(join(scopeDir, file));
      const found = checkTranslation(english, messages);
      problems.push(
        ...found.map((problem) => `${scope}/${file}: ${problem}`),
        ...oldNameProblems(`${scope}/${file}`, messages),
      );
    } catch (error) {
      problems.push(`${scope}/${file}: ${firstLine(error)}`);
    }
  }
  return problems;
}

/**
 * Problems for quoted `'<scope>.<key>'` literals in non-spec TypeScript under `roots` that the
 * scope's en.json lacks, other than injection token descriptions. The keys manager sees keys only inside translate calls and templates,
 * so keys stored as data (preference descriptors, option catalogues) are checked here.
 */
export function checkSourceKeys(
  dir = I18N_DIR,
  roots = [join(ROOT, 'libs'), join(ROOT, 'apps/trinity/src')],
  notKeys = NOT_KEYS,
) {
  const known = new Map();
  for (const scope of readdirSync(dir)) {
    const file = join(dir, scope, 'en.json');
    if (scope === 'common' || !existsSync(file)) continue;
    known.set(
      scope,
      new Set(flatten(readObject(file)).map(([key]) => `${scope}.${key}`)),
    );
  }
  if (known.size === 0) return [];
  // An injection token's description may look like a key (`'auth.new-device-sign-in'`).
  const literal = new RegExp(
    `(?<!InjectionToken(?:<[^()]*>)?\\(\\s*)'((?:${[...known.keys()].join('|')})(?:\\.[\\w-]+)+)'`,
    'g',
  );
  const problems = [];
  for (const root of roots) {
    for (const file of readdirSync(root, { recursive: true })) {
      if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
      const source = readFileSync(join(root, file), 'utf8');
      for (const [, key] of source.matchAll(literal)) {
        if (!known.get(key.split('.')[0]).has(key) && !notKeys.has(key)) {
          problems.push(
            `${file}: ${key} is not in en (if it is not a translation key, add it to NOT_KEYS in scripts/i18n-contract.mjs)`,
          );
        }
      }
    }
  }
  return problems;
}

function scopedKeys(dir) {
  const keys = [];
  for (const scope of readdirSync(dir)) {
    const file = join(dir, scope, 'en.json');
    if (!existsSync(file)) continue;
    for (const [key] of flatten(readObject(file))) {
      keys.push(scope === 'common' ? key : `${scope}.${key}`);
    }
  }
  return keys;
}

/**
 * English keys that no non-spec source under `roots` writes. The keys manager lists them only
 * as a warning, because it cannot see a key held as data or built in code. A key counts as
 * written when source has, in quotes: the whole key; the key's start and the rest of it in
 * files of one folder (a template's `prefix` and its `t('…')`, or a component's relative key
 * table); or the fixed start of a key built in code, up to a dot (`` `call.ended.${reason}` ``).
 */
export function checkUnusedKeys(
  dir = I18N_DIR,
  roots = [join(ROOT, 'libs'), join(ROOT, 'apps/trinity/src')],
  keys = scopedKeys(dir),
) {
  const starts = new Set(
    keys.flatMap((key) =>
      [...key.matchAll(/\./g)].map(({ index }) => key.slice(0, index)),
    ),
  );
  const folders = new Map();
  for (const root of roots) {
    for (const file of readdirSync(root, { recursive: true })) {
      if (!/\.(ts|html)$/.test(file) || /\.(spec|stories)\.ts$/.test(file)) {
        continue;
      }
      const folder = join(root, dirname(file));
      const found = folders.get(folder) ?? { whole: new Set(), built: [] };
      folders.set(folder, found);
      const source = readFileSync(join(root, file), 'utf8');
      for (const { 0: text, index } of source.matchAll(
        /(?<=['"`])[\w-]+(?:\.[\w-]+)*\.?(?=['"`]|\$\{)/g,
      )) {
        if (!text.endsWith('.') && source[index + text.length] !== '$') {
          found.whole.add(text);
        } else if (text.endsWith('.')) {
          found.built.push(text);
        }
      }
    }
  }
  const written = new Set();
  const built = new Set();
  for (const found of folders.values()) {
    const before = [
      '',
      ...[...found.whole]
        .filter((text) => starts.has(text))
        .map((s) => `${s}.`),
    ];
    for (const start of before) {
      for (const text of found.whole) written.add(start + text);
      for (const text of found.built) {
        if (starts.has((start + text).slice(0, -1))) built.add(start + text);
      }
    }
  }
  return keys
    .filter(
      (key) =>
        !written.has(key) && ![...built].some((start) => key.startsWith(start)),
    )
    .map(
      (key) =>
        `${key}: in en but not used in source (remove it, or see contributing/translations#check)`,
    );
}

/**
 * The keys manager exits 0 with "No translation files found" when its paths match nothing,
 * so a wrong path in the config would pass silently.
 */
export function checkConfig(config, root = ROOT) {
  const paths = [
    join(config.rootTranslationsPath, 'en.json'),
    ...config.keysManager.input,
  ];
  return paths
    .filter((path) => !existsSync(join(root, path)))
    .map((path) => `transloco.config.cjs: ${path} does not exist`);
}

if (import.meta.main) {
  const config = createRequire(import.meta.url)('../transloco.config.cjs');
  const problems = [
    ...checkConfig(config),
    ...checkAll(),
    ...checkSourceKeys(),
    ...checkUnusedKeys(),
    ...checkCatalog(SHELL_I18N_DIR, 'electron'),
    ...checkUnusedKeys(
      undefined,
      [join(ROOT, 'electron/src')],
      Object.keys(readObject(join(SHELL_I18N_DIR, 'en.json'))),
    ),
  ];
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
