// Writes the git-ignored apps/trinity/src/assets/licences/packages.json: the version and
// source link of every package the app can bundle. Angular's 3rdpartylicenses.txt has the
// licence texts but neither, and the About screen joins the two by package name. Run
// before build/serve through the `licence-packages` Nx target.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'apps/trinity/src/assets/licences/packages.json');

/** An https link for a package.json `repository` (string, `{ url }` or GitHub shorthand). */
function sourceUrl(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url;
  if (!raw) return undefined;
  const url = raw
    .replace(/^github:/, '')
    .replace(/^[\w.-]+\/[\w.-]+$/, 'https://github.com/$&')
    .replace(/^git\+/, '')
    .replace(/^(?:git|ssh):\/\/(?:git@)?/, 'https://')
    .replace(/\.git$/, '');
  return url.startsWith('https://') ? url : undefined;
}

/** Whether version `a` is later than `b`: a release is later than its own prereleases. */
function newer(a, b) {
  const [coreA, preA] = a.split(/-(.*)/);
  const [coreB, preB] = b.split(/-(.*)/);
  const order = (x, y) => x.localeCompare(y, undefined, { numeric: true });
  if (order(coreA, coreB) !== 0) return order(coreA, coreB) > 0;
  if (!preA || !preB) return !preA && Boolean(preB);
  return order(preA, preB) > 0;
}

/** The file's content for `{ name, version, repository?, homepage? }` entries (pure). */
export function renderPackages(entries) {
  const packages = {};
  for (const { name, version, repository, homepage } of entries) {
    if (packages[name] && !newer(version, packages[name].version)) continue;
    const source =
      sourceUrl(repository) ??
      (homepage?.startsWith('https://') ? homepage : undefined);
    packages[name] = { version, ...(source ? { source } : {}) };
  }
  const sorted = Object.keys(packages)
    .sort()
    .map((name) => [name, packages[name]]);
  return `${JSON.stringify(Object.fromEntries(sorted))}\n`;
}

/** The manifests of the root `dependencies` and everything they depend on, in pnpm's layout. */
function productionManifests(root) {
  const seen = new Map();
  const visit = (dir) => {
    if (!existsSync(join(dir, 'package.json'))) return;
    const real = realpathSync(dir);
    if (seen.has(real)) return;
    const manifest = JSON.parse(
      readFileSync(join(real, 'package.json'), 'utf8'),
    );
    seen.set(real, manifest);
    // pnpm puts a package's dependencies beside it, in the node_modules that holds it; a
    // workspace package keeps its own.
    const holder = real.lastIndexOf('/node_modules/');
    const siblings =
      holder === -1 ? null : real.slice(0, holder + '/node_modules/'.length);
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
    })) {
      visit(join(real, 'node_modules', name));
      if (siblings) visit(join(siblings, name));
    }
  };
  const { dependencies } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  for (const name of Object.keys(dependencies))
    visit(join(root, 'node_modules', name));
  return [...seen.values()];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const contents = renderPackages(productionManifests(ROOT));
  // Only on a change, so a rebuild does not touch a file the dev server watches.
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== contents) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, contents);
  }
}
