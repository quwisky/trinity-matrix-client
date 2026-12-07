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
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'apps/trinity/src/assets/licences/native.json');
const MANUAL = join(ROOT, 'native/third-party/manual.json');
const CRATE_COPYRIGHTS = join(ROOT, 'native/third-party/crate-copyrights.json');
const COMBINED_CRATES = join(
  ROOT,
  'native/third-party/combined-licence-crates.json',
);
const TEXTS = join(ROOT, 'native/third-party/texts');

const LICENCE_FILE = /^(licen[cs]e|copying|copyright|notice|unlicense)/i;
/** The targets build-android.sh and build-ios.sh compile the library for. */
const TARGETS = [
  'aarch64-linux-android',
  'x86_64-linux-android',
  'aarch64-apple-ios',
  'aarch64-apple-ios-sim',
];
const NATIVE_PLUGIN =
  /^(@capacitor\/|@capgo\/capacitor-|@capawesome\/capacitor-)/;
const GROUP_OF_PACKAGE = {
  '@capacitor/android': 'android',
  '@capacitor/ios': 'ios',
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
  return (
    io
      .list(dir)
      .filter((name) => LICENCE_FILE.test(name))
      .sort()
      .map((name) => io.read(dir, name))
      // A directory of that name reads as nothing.
      .filter((text) => text !== undefined)
  );
}

/**
 * A copyright line still in template form, which a hand-kept copyright replaces. Apache-2.0's
 * appendix (`[yyyy] [name of copyright owner]`) is part of that licence.
 */
const TEMPLATE_COPYRIGHT =
  /^Copyright\b.*[<[](?:year|owner|copyright holders?|fullname|author)[>\]].*$/im;
const NEEDS_EVERY_LICENCE = /^(licen[cs]e|copying|unlicense)/i;

/**
 * The packages the library links on any of its targets: those `cargo tree -e normal --prefix
 * none` lists, one output per target. Build scripts' and tests' own dependencies, and
 * features only they turn on, are not in the binary.
 */
export function shippedPackages(metadata, trees) {
  const linked = new Set(
    trees.flatMap((tree) =>
      matches(tree, /^(\S+ v\S+)/gm).map((line) => line.replace(' v', '@')),
    ),
  );
  const byKey = new Map(
    metadata.packages.map((crate) => [`${crate.name}@${crate.version}`, crate]),
  );
  return [...linked].map((key) => {
    if (!byKey.has(key))
      throw new Error(
        `cargo tree lists ${key}, which cargo metadata does not.`,
      );
    return byKey.get(key);
  });
}

/**
 * One component per registry crate in `cargo metadata` output. `copyrights` has, by crate
 * name, the line that replaces a template copyright line. `combined` names the crates whose
 * single licence file was checked by hand to hold every licence they need.
 */
export function cargoComponents(metadata, io, copyrights = {}, combined = []) {
  const usedCopyrights = new Set();
  const usedCombined = new Set();
  const components = metadata.packages
    .filter((crate) => crate.source !== null)
    .map((crate) => {
      if (!crate.license)
        throw new Error(`Crate ${crate.name} declares no licence.`);
      const dir = dirname(crate.manifest_path);
      let texts = licenceFileTexts(dir, io);
      if (texts.length === 0) {
        texts = spdxIds(crate.license).map((id) => {
          const text = io.canonical(id);
          if (!text)
            throw new Error(
              `Crate ${crate.name} ships no licence file and ${id} has no canonical text.`,
            );
          return text;
        });
      } else {
        const needed = crate.license.split(/\s+AND\s+/).length;
        const shipped = io
          .list(dir)
          .filter(
            (name) =>
              NEEDS_EVERY_LICENCE.test(name) &&
              io.read(dir, name) !== undefined,
          ).length;
        // shortcut: counts files, does not match them to ids; the hand-kept list covers the rest.
        if (shipped < needed) {
          if (!combined.includes(crate.name))
            throw new Error(
              `Crate ${crate.name} needs every licence in "${crate.license}" but ships ${shipped} licence file(s). ` +
                'Read them; if they hold every licence, add the crate to native/third-party/combined-licence-crates.json.',
            );
          usedCombined.add(crate.name);
        }
      }
      const copyright = copyrights[crate.name];
      if (copyright && texts.some((text) => TEMPLATE_COPYRIGHT.test(text))) {
        usedCopyrights.add(crate.name);
        texts = texts.map((text) =>
          text.replace(TEMPLATE_COPYRIGHT, () => copyright),
        );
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
  const unusedCopyrights = Object.keys(copyrights).filter(
    (name) => !usedCopyrights.has(name),
  );
  if (unusedCopyrights.length)
    throw new Error(
      `native/third-party/crate-copyrights.json has entries that change nothing; remove them: ${unusedCopyrights.join(', ')}`,
    );
  const unusedCombined = combined.filter((name) => !usedCombined.has(name));
  if (unusedCombined.length)
    throw new Error(
      `native/third-party/combined-licence-crates.json has entries no crate needs; remove them: ${unusedCombined.join(', ')}`,
    );
  return components;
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

/**
 * Hand-kept entries, each with the canonical text of its licence. An entry's `copyright`
 * replaces the placeholder copyright line of the MIT and BSD texts.
 */
export function manualComponents(manual, canonical) {
  return manual.map(({ copyright, ...entry }) => {
    const text = canonical(entry.license);
    if (!text)
      throw new Error(
        `Entry ${entry.name}: ${entry.license} has no canonical text.`,
      );
    return {
      ...entry,
      texts: [
        copyright ? text.replace(TEMPLATE_COPYRIGHT, () => copyright) : text,
      ],
    };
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
  read: (dir, name) => {
    const path = join(dir, name);
    return statSync(path).isFile() ? readFileSync(path, 'utf8') : undefined;
  },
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
  return names
    .map((name) => join(ROOT, 'node_modules', name))
    .map((dir) => ({ dir, manifest: readJson(join(dir, 'package.json')) }));
}

const matches = (text, pattern) =>
  [...text.matchAll(pattern)].map(([, found]) => found);
const readIfThere = (path) =>
  existsSync(path) ? readFileSync(path, 'utf8') : '';
const unique = (values) => [...new Set(values)].sort();

/**
 * The libraries the native projects declare: Maven coordinates as `group:artifact`, Swift
 * packages as their URL without `.git`. Covers the app, the local plugins and the plugin
 * projects that Capacitor links from node_modules.
 */
const CAPACITOR_SWIFT_PACKAGE =
  /^https:\/\/github\.com\/ionic-team\/capacitor(?:-swift-pm)?$/;

export function declaredNativeDependencies(root) {
  const missing = [];
  /** A manifest Capacitor links to: one that is not there would silently drop out of the check. */
  const linked = (path) => {
    if (!existsSync(path)) missing.push(relative(root, path));
    return readIfThere(path);
  };

  const android = join(root, 'android');
  const local = join(root, 'libs/native');
  const gradleFiles = [
    join(android, 'app/build.gradle'),
    ...diskIo
      .list(local)
      .map((name) => join(local, name, 'android/build.gradle')),
  ].map((path) => [path, readIfThere(path)]);
  for (const path of matches(
    readIfThere(join(android, 'capacitor.settings.gradle')),
    /new File\('([^']+)'\)/g,
  )) {
    const file = join(android, path, 'build.gradle');
    gradleFiles.push([file, linked(file)]);
  }
  const maven = [];
  const unreadable = [];
  for (const [path, text] of gradleFiles) {
    // Configurations that reach a release build; debug and test ones do not ship.
    for (const [line, declaration] of text.matchAll(
      /^\s*(?:implementation|api|runtimeOnly|release(?:Implementation|Api|RuntimeOnly))\b(.*)$/gm,
    )) {
      const coordinate = /['"]([\w.-]+:[\w.-]+)(?::[^'"]*)?['"]/.exec(
        declaration,
      );
      const mapped =
        /group:\s*['"]([^'"]+)['"],\s*name:\s*['"]([^'"]+)['"]/.exec(
          declaration,
        );
      if (coordinate) maven.push(coordinate[1]);
      else if (mapped) maven.push(`${mapped[1]}:${mapped[2]}`);
      else if (!/\b(?:project|fileTree|files)\(/.test(declaration))
        unreadable.push(`${relative(root, path)}: ${line.trim()}`);
    }
  }

  const spm = join(root, 'ios/App/CapApp-SPM');
  const manifest = readIfThere(join(spm, 'Package.swift'));
  const swiftManifests = [
    manifest,
    ...matches(manifest, /path: "([^"]+)"/g).map((path) =>
      linked(join(spm, path, 'Package.swift')),
    ),
  ];
  const swift = [
    ...swiftManifests.flatMap((text) =>
      matches(text, /\.package\([^)\n]*?\burl:\s*"([^"]+)"/g),
    ),
    ...matches(
      readIfThere(join(root, 'ios/App/App.xcodeproj/project.pbxproj')),
      /repositoryURL = "([^"]+)"/g,
    ),
  ]
    .map((url) => url.replace(/\.git$/, ''))
    // `cap sync` repoints every plugin's Capacitor package at node_modules/@capacitor/ios,
    // which the npm list covers, so these two URLs are never fetched.
    .filter((url) => !CAPACITOR_SWIFT_PACKAGE.test(url));

  return {
    maven: unique(maven),
    swift: unique(swift),
    missing: unique(missing),
    unreadable: unique(unreadable),
  };
}

/** What `--check` reports: one line per problem, none when the asset is complete and current. */
export function checkProblems({ committed, fresh, declared, manual }) {
  const androidEntries = manual.filter((entry) => entry.group === 'android');
  const iosEntries = manual.filter((entry) => entry.group === 'ios');
  const names = new Set(androidEntries.map((entry) => entry.name));
  const sources = new Set(iosEntries.map((entry) => entry.source));
  const { components = [], texts = {} } = JSON.parse(committed);
  return [
    ...(committed === fresh
      ? []
      : ['stale: run node scripts/third-party-licenses.mjs']),
    ...(declared.missing ?? []).map((path) => `missing manifest: ${path}`),
    ...(declared.unreadable ?? []).map(
      (line) => `unreadable dependency: ${line}`,
    ),
    ...declared.maven
      .filter((coordinate) => !names.has(coordinate))
      .map((it) => `missing entry: ${it}`),
    ...declared.swift
      .filter((url) => !sources.has(url))
      .map((it) => `missing entry: ${it}`),
    ...androidEntries
      .filter((entry) => !declared.maven.includes(entry.name))
      .map((entry) => `unused entry: ${entry.name}`),
    ...iosEntries
      .filter((entry) => !declared.swift.includes(entry.source))
      .map((entry) => `unused entry: ${entry.name}`),
    ...components
      .filter((component) => !component.license)
      .map(({ name }) => `empty licence: ${name}`),
    ...components
      .filter((component) => !component.texts?.length)
      .map(({ name }) => `empty text: ${name}`),
    ...components
      .filter((component) =>
        component.texts?.some((id) => TEMPLATE_COPYRIGHT.test(texts[id])),
      )
      .map(({ name }) => `placeholder copyright: ${name}`),
  ];
}

/** The asset file's content for the dependencies installed in this checkout. */
export function generate() {
  const manifest = join(ROOT, 'native/crypto/Cargo.toml');
  const cargo = (...args) =>
    execFileSync('cargo', [...args, '--locked', '--manifest-path', manifest], {
      // In the crate's directory, so cargo uses the toolchain rust-toolchain.toml pins.
      cwd: dirname(manifest),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  const metadata = {
    packages: shippedPackages(
      JSON.parse(cargo('metadata', '--all-features', '--format-version', '1')),
      TARGETS.map((target) =>
        cargo(
          'tree',
          '-e',
          'normal',
          '--all-features',
          '--prefix',
          'none',
          '--target',
          target,
        ),
      ),
    ),
  };
  const asset = buildAsset([
    ...cargoComponents(
      metadata,
      diskIo,
      readJson(CRATE_COPYRIGHTS),
      readJson(COMBINED_CRATES),
    ),
    ...npmComponents(nativePackages(), diskIo),
    ...manualComponents(readJson(MANUAL), diskIo.canonical),
  ]);
  return `${JSON.stringify(asset)}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const problems = checkProblems({
      committed: readIfThere(OUT) || '{}',
      fresh: generate(),
      declared: declaredNativeDependencies(ROOT),
      manual: readJson(MANUAL),
    });
    for (const problem of problems) console.error(problem);
    process.exitCode = problems.length ? 1 : 0;
  } else {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, generate());
  }
}
