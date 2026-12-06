import { describe, expect, it } from 'vitest';
import {
  buildAsset,
  cargoComponents,
  manualComponents,
  npmComponents,
  spdxIds,
} from './third-party-licenses.mjs';

/** An in-memory file tree: `{ dir: { fileName: text } }`, plus the canonical texts by id. */
function fakeIo(tree, canonical = {}) {
  return {
    list: (dir) => Object.keys(tree[dir] ?? {}),
    read: (dir, name) => tree[dir][name],
    canonical: (id) => canonical[id],
  };
}

const crate = (name, license, extra = {}) => ({
  name,
  version: '1.0.0',
  license,
  source: 'registry+https://github.com/rust-lang/crates.io-index',
  repository: `https://example.org/${name}`,
  manifest_path: `/reg/${name}/Cargo.toml`,
  ...extra,
});

describe('spdxIds', () => {
  it.each([
    ['MIT OR Apache-2.0', ['MIT', 'Apache-2.0']],
    [
      '(MIT OR Apache-2.0) AND Unicode-3.0',
      ['MIT', 'Apache-2.0', 'Unicode-3.0'],
    ],
    ['Apache-2.0 WITH LLVM-exception', ['Apache-2.0']],
    ['MIT/Apache-2.0', ['MIT', 'Apache-2.0']],
  ])('reads %s', (expression, ids) => {
    expect(spdxIds(expression)).toEqual(ids);
  });
});

describe('cargoComponents', () => {
  it('gives a crate the text of each licence file in its directory', () => {
    const io = fakeIo({
      '/reg/serde': {
        'LICENSE-MIT': 'mit text',
        'LICENSE-APACHE': 'apache text',
        'README.md': 'x',
      },
    });
    expect(
      cargoComponents({ packages: [crate('serde', 'MIT OR Apache-2.0')] }, io),
    ).toEqual([
      {
        name: 'serde',
        version: '1.0.0',
        license: 'MIT OR Apache-2.0',
        group: 'crypto',
        source: 'https://example.org/serde',
        texts: ['apache text', 'mit text'],
      },
    ]);
  });

  it("leaves out the workspace's own crate", () => {
    const own = crate('trinity-crypto', 'MIT', { source: null });
    expect(cargoComponents({ packages: [own] }, fakeIo({}))).toEqual([]);
  });

  it('falls back to the canonical text of each id when a crate has no licence file', () => {
    const io = fakeIo(
      { '/reg/ruma': { 'README.md': 'x' } },
      { MIT: 'canonical mit', 'Apache-2.0': 'canonical apache' },
    );
    const [ruma] = cargoComponents(
      { packages: [crate('ruma', 'MIT OR Apache-2.0')] },
      io,
    );
    expect(ruma.texts).toEqual(['canonical mit', 'canonical apache']);
  });

  it('names the crate and the id that has no text at all', () => {
    const io = fakeIo({}, { MIT: 'canonical mit' });
    expect(() =>
      cargoComponents({ packages: [crate('odd', 'MIT OR Zlib')] }, io),
    ).toThrow(/odd.*Zlib/);
  });

  it('refuses a crate that declares no licence', () => {
    expect(() =>
      cargoComponents({ packages: [crate('bare', null)] }, fakeIo({})),
    ).toThrow(/bare/);
  });
});

describe('npmComponents', () => {
  const pkg = (dir, name, repository) => ({
    dir,
    manifest: { name, version: '8.0.0', license: 'MIT', repository },
  });

  it('puts the platform packages and Electron in their own group', () => {
    const io = fakeIo({
      '/a': { LICENSE: 'a' },
      '/i': { LICENSE: 'i' },
      '/e': { LICENSE: 'e' },
    });
    const groups = npmComponents(
      [
        pkg('/a', '@capacitor/android'),
        pkg('/i', '@capacitor/ios'),
        pkg('/e', 'electron'),
      ],
      io,
    ).map((component) => [component.name, component.group, component.texts]);
    expect(groups).toEqual([
      ['@capacitor/android', 'android', ['a']],
      ['@capacitor/ios', 'ios', ['i']],
      ['electron', 'desktop', ['e']],
    ]);
  });

  it('lists a plugin once for each native folder it has', () => {
    const io = fakeIo({
      '/p': { LICENSE: 'p', android: '', ios: '' },
      '/q': { LICENSE: 'q', ios: '' },
    });
    const groups = npmComponents(
      [
        pkg('/p', '@capacitor/app'),
        pkg('/q', '@capgo/capacitor-x'),
        pkg('/none', '@capacitor/core'),
      ],
      io,
    ).map((component) => `${component.name}:${component.group}`);
    expect(groups).toEqual([
      '@capacitor/app:android',
      '@capacitor/app:ios',
      '@capgo/capacitor-x:ios',
    ]);
  });

  it('reads the source from the repository, without git+ and .git', () => {
    const io = fakeIo({ '/e': { LICENSE: 'e' }, '/f': { LICENSE: 'f' } });
    const sources = npmComponents(
      [
        pkg('/e', 'electron', {
          type: 'git',
          url: 'git+https://github.com/ionic-team/capacitor.git',
        }),
        pkg('/f', 'electron', 'https://github.com/electron/electron'),
      ],
      io,
    ).map((component) => component.source);
    expect(sources).toEqual([
      'https://github.com/ionic-team/capacitor',
      'https://github.com/electron/electron',
    ]);
  });

  it('names a package that ships no licence file', () => {
    expect(() =>
      npmComponents([pkg('/e', 'electron')], fakeIo({ '/e': {} })),
    ).toThrow(/electron/);
  });
});

describe('manualComponents', () => {
  it('attaches the canonical text of the entry licence', () => {
    const entry = {
      name: 'androidx.core:core',
      group: 'android',
      license: 'Apache-2.0',
      source: 'https://s',
    };
    expect(
      manualComponents([entry], (id) => ({ 'Apache-2.0': 'apache' })[id]),
    ).toEqual([{ ...entry, texts: ['apache'] }]);
  });

  it('names the entry whose licence has no canonical text', () => {
    const entry = {
      name: 'Thing',
      group: 'ios',
      license: 'Zlib',
      source: 'https://s',
    };
    expect(() => manualComponents([entry], () => undefined)).toThrow(
      /Thing.*Zlib/,
    );
  });
});

describe('buildAsset', () => {
  const a = {
    name: 'a',
    version: '2.0.0',
    license: 'MIT',
    group: 'crypto',
    texts: ['same\r\ntext\n'],
  };
  const a1 = { ...a, version: '1.0.0' };
  const b = {
    name: 'b',
    license: 'MIT',
    group: 'android',
    source: 'https://b',
    texts: ['same\ntext', 'other'],
  };

  it('stores identical texts once, under a 12-character id', () => {
    const asset = buildAsset([a, b]);
    expect(Object.values(asset.texts).sort()).toEqual(['other', 'same\ntext']);
    expect(
      Object.keys(asset.texts).every((id) => /^[0-9a-f]{12}$/.test(id)),
    ).toBe(true);
    const [first] = asset.components;
    expect(asset.texts[first.texts[0]]).toBe('same\ntext');
  });

  it('orders components by group, name and version whatever the input order', () => {
    const asset = buildAsset([a, b, a1]);
    expect(
      asset.components.map((c) => `${c.group}/${c.name}/${c.version}`),
    ).toEqual(['android/b/undefined', 'crypto/a/1.0.0', 'crypto/a/2.0.0']);
    expect(JSON.stringify(buildAsset([a1, b, a]))).toBe(JSON.stringify(asset));
  });
});
