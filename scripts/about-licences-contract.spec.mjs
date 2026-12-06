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
    const paths = [
      ...read('libs/feature/settings/src/lib/settings-sections.ts').matchAll(
        /^\s+path: '([a-z-]+)',$/gm,
      ),
    ].map(([, path]) => `/settings/${path}`);
    expect(paths.length).toBeGreaterThan(10);
    const rewrites = read('container/sws.toml');
    const smoke = read('container/smoke.mjs');
    expect(
      paths.filter((path) => !rewrites.includes(`source = "${path}"`)),
    ).toEqual([]);
    expect(paths.filter((path) => !smoke.includes(`'${path}'`))).toEqual([]);
  });
});
