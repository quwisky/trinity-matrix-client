// Writes apps/trinity/src/assets/licences/native.json: the licences of what Trinity ships
// outside the JavaScript bundle (Rust crates, native npm packages, Gradle/Swift libraries,
// Chromium). The About screen reads it. Needs cargo, so it is committed and checked in CI
// rather than generated in the web build.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'apps/trinity/src/assets/licences/native.json');
const MANUAL = join(ROOT, 'native/third-party/manual.json');
const TEXTS = join(ROOT, 'native/third-party/texts');

const LICENCE_FILE = /^(licen[cs]e|copying)/i;
const NATIVE_PLUGIN =
  /^(@capacitor\/|@capgo\/capacitor-|@capawesome\/capacitor-)/;
const GROUP_OF_PACKAGE = {
  '@capacitor/android': 'android',
  '@capacitor/ios': 'ios',
  electron: 'desktop',
};

/** The licence ids in an SPDX expression, or in cargo's old `A/B` form; exceptions are dropped. */
export function spdxIds(expression) {
  const ids = expression
    .replace(/\s+WITH\s+\S+/g, '')
    .split(/\s+(?:OR|AND)\s+|[/()]/)
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set(ids)];
}

function licenceFileTexts(dir, io) {
  return io
    .list(dir)
    .filter((name) => LICENCE_FILE.test(name))
    .sort()
    .map((name) => io.read(dir, name));
}

/** One component per registry crate in `cargo metadata` output. */
export function cargoComponents(metadata, io) {
  return metadata.packages
    .filter((crate) => crate.source !== null)
    .map((crate) => {
      if (!crate.license)
        throw new Error(`Crate ${crate.name} declares no licence.`);
      let texts = licenceFileTexts(dirname(crate.manifest_path), io);
      if (texts.length === 0) {
        texts = spdxIds(crate.license).map((id) => {
          const text = io.canonical(id);
          if (!text)
            throw new Error(
              `Crate ${crate.name} ships no licence file and ${id} has no canonical text.`,
            );
          return text;
        });
      }
      return {
        name: crate.name,
        version: crate.version,
        license: crate.license,
        group: 'crypto',
        ...(crate.repository ? { source: crate.repository } : {}),
        texts,
      };
    });
}

function repositoryUrl(repository) {
  const url = typeof repository === 'string' ? repository : repository?.url;
  return url?.replace(/^git\+/, '').replace(/\.git$/, '');
}

/** Components for `{ dir, manifest }` npm packages: one per platform the package has code for. */
export function npmComponents(packages, io) {
  return packages.flatMap(({ dir, manifest }) => {
    const files = io.list(dir);
    const groups = GROUP_OF_PACKAGE[manifest.name]
      ? [GROUP_OF_PACKAGE[manifest.name]]
      : ['android', 'ios'].filter((platform) => files.includes(platform));
    if (groups.length === 0) return [];
    const texts = licenceFileTexts(dir, io);
    if (texts.length === 0)
      throw new Error(`Package ${manifest.name} ships no licence file.`);
    const source = repositoryUrl(manifest.repository);
    return groups.map((group) => ({
      name: manifest.name,
      version: manifest.version,
      license: manifest.license,
      group,
      ...(source ? { source } : {}),
      texts,
    }));
  });
}

/** Hand-kept entries, each with the canonical text of its licence. */
export function manualComponents(manual, canonical) {
  return manual.map((entry) => {
    const text = canonical(entry.license);
    if (!text)
      throw new Error(
        `Entry ${entry.name}: ${entry.license} has no canonical text.`,
      );
    return { ...entry, texts: [text] };
  });
}

const normalise = (text) => text.replace(/\r\n?/g, '\n').trimEnd();
const textId = (text) =>
  createHash('sha256').update(text).digest('hex').slice(0, 12);
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The asset: every text stored once by content id, components in a stable order. */
export function buildAsset(components) {
  const texts = {};
  const listed = components
    .map((component) => ({
      ...component,
      texts: component.texts.map((raw) => {
        const text = normalise(raw);
        const id = textId(text);
        texts[id] = text;
        return id;
      }),
    }))
    .sort(
      (a, b) =>
        compare(a.group, b.group) ||
        compare(a.name, b.name) ||
        compare(a.version ?? '', b.version ?? ''),
    );
  return {
    texts: Object.fromEntries(
      Object.entries(texts).sort(([a], [b]) => compare(a, b)),
    ),
    components: listed,
  };
}

const diskIo = {
  list: (dir) => (existsSync(dir) ? readdirSync(dir) : []),
  read: (dir, name) => readFileSync(join(dir, name), 'utf8'),
  canonical: (id) => {
    const path = join(TEXTS, `${id}.txt`);
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  },
};

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function nativePackages() {
  const names = Object.keys(
    readJson(join(ROOT, 'package.json')).dependencies,
  ).filter((name) => NATIVE_PLUGIN.test(name));
  const dirs = [
    ...names.map((name) => join(ROOT, 'node_modules', name)),
    join(ROOT, 'electron/node_modules/electron'),
  ];
  return dirs.map((dir) => ({
    dir,
    manifest: readJson(join(dir, 'package.json')),
  }));
}

/** The asset file's content for the dependencies installed in this checkout. */
export function generate() {
  const metadata = JSON.parse(
    execFileSync(
      'cargo',
      [
        'metadata',
        '--locked',
        '--format-version',
        '1',
        '--manifest-path',
        join(ROOT, 'native/crypto/Cargo.toml'),
      ],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  const asset = buildAsset([
    ...cargoComponents(metadata, diskIo),
    ...npmComponents(nativePackages(), diskIo),
    ...manualComponents(readJson(MANUAL), diskIo.canonical),
  ]);
  return `${JSON.stringify(asset)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, generate());
}
