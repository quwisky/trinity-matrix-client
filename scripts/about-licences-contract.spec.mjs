import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('About licences contract', () => {
  it("bundles an exact copy of the repository's LICENSE", () => {
    // The app reads the copy: Capacitor serves the app shell for a path with no extension.
    expect(read('apps/trinity/src/assets/licences/trinity.txt')).toBe(
      read('LICENSE'),
    );
  });

  it('gives every Settings section a web container route and a smoke check', () => {
    const sections = read('libs/feature/settings/src/lib/settings-sections.ts');
    const paths = [...sections.matchAll(/^\s+path: '([^']+)',$/gm)].map(
      ([, path]) => `/settings/${path}`,
    );
    // A path the pattern cannot read fails here instead of going unchecked.
    expect(paths).toHaveLength(sections.match(/^\s+path: /gm).length);
    const rewrites = read('container/sws.toml');
    const smoke = read('container/smoke.mjs');
    expect(
      paths.filter((path) => !rewrites.includes(`source = "${path}"`)),
    ).toEqual([]);
    expect(paths.filter((path) => !smoke.includes(`'${path}'`))).toEqual([]);
  });

  it('runs these checks for a change to the web container alone', () => {
    // `nx affected` reaches scripts:test through the project graph, not through its inputs.
    expect(
      JSON.parse(read('scripts/project.json')).implicitDependencies,
    ).toContain(JSON.parse(read('container/project.json')).name);
  });
});
