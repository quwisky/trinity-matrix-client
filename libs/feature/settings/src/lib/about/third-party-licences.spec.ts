import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ThirdPartyLicencesService,
  parseAngularLicences,
} from './third-party-licences';

const DASHES = '-'.repeat(80);
const FILE = `
${DASHES}
Package: rxjs
License: "Apache-2.0"

                               Apache License
                         Version 2.0, January 2004

${DASHES}
Package: tslib
License: "0BSD"

Copyright (c) Microsoft Corporation.

${DASHES}
Package: @matrix-org/matrix-sdk-crypto-wasm
License: "(MIT OR Apache-2.0)"

Dual text
`;

function answer(body: string, status = 200): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  );
}

/** Answers each bundled file by its path; a missing one is a 404, a number is that status. */
function serve(files: Record<string, string | number>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL) => {
      const path = url.pathname.replace(/^\//, '');
      const file = files[path];
      if (typeof file === 'number') return new Response('', { status: file });
      return file === undefined
        ? new Response('Not found', { status: 404 })
        : new Response(file);
    }),
  );
}

const ANGULAR = '3rdpartylicenses.txt';
const NATIVE = 'assets/licences/native.json';
const PACKAGES = 'assets/licences/packages.json';
const NATIVE_FILE = JSON.stringify({
  texts: { aaa: 'MIT text', bbb: 'Apache text' },
  components: [
    {
      name: 'serde',
      version: '1.0.229',
      license: 'MIT OR Apache-2.0',
      group: 'crypto',
      source: 'https://github.com/serde-rs/serde',
      texts: ['bbb', 'aaa'],
    },
    { name: 'lost', license: 'MIT', group: 'crypto', texts: ['zzz'] },
    { name: 'odd', license: 'MIT', group: 'windows', texts: ['aaa'] },
    {
      name: 'Chromium',
      license: 'BSD-3-Clause',
      group: 'desktop',
      texts: ['aaa'],
    },
  ],
});

describe('parseAngularLicences', () => {
  it('reads each block into an app component', () => {
    const components = parseAngularLicences(FILE);

    expect(components.map((c) => [c.name, c.license, c.group])).toEqual([
      ['rxjs', 'Apache-2.0', 'app'],
      ['tslib', '0BSD', 'app'],
      ['@matrix-org/matrix-sdk-crypto-wasm', 'MIT OR Apache-2.0', 'app'],
    ]);
    // Only the blank line after the header goes; the text's own indentation stays.
    expect(components[0].text).toBe(
      '                               Apache License\n                         Version 2.0, January 2004',
    );
    expect(components[1].text).toBe('Copyright (c) Microsoft Corporation.');
  });

  it('skips a block without a package or licence line and keeps going', () => {
    const broken = `\n${DASHES}\nPackage: nameless-licence\n\ntext\n${FILE}`;

    expect(parseAngularLicences(broken).map((c) => c.name)).toEqual([
      'rxjs',
      'tslib',
      '@matrix-org/matrix-sdk-crypto-wasm',
    ]);
  });

  it('reads a file with CRLF line endings', () => {
    const components = parseAngularLicences(FILE.replace(/\n/g, '\r\n'));

    expect(components.map((c) => c.name)).toEqual([
      'rxjs',
      'tslib',
      '@matrix-org/matrix-sdk-crypto-wasm',
    ]);
    expect(components[1].text).toBe('Copyright (c) Microsoft Corporation.');
  });

  it('drops only the parentheses that wrap the whole licence expression', () => {
    const licence = (expression: string): string =>
      parseAngularLicences(
        `${DASHES}\nPackage: x\nLicense: "${expression}"\n\ntext\n`,
      )[0].license;

    expect(licence('(MIT OR Apache-2.0)')).toBe('MIT OR Apache-2.0');
    expect(licence('(MIT AND (ISC OR 0BSD))')).toBe('MIT AND (ISC OR 0BSD)');
    expect(licence('(MIT) OR (Apache-2.0)')).toBe('(MIT) OR (Apache-2.0)');
  });

  it('keeps a line of 80 dashes that is part of a licence text', () => {
    const file = `${DASHES}\nPackage: ruled\nLicense: "MIT"\n\nabove\n${DASHES}\nbelow\n\n${DASHES}\nPackage: next\nLicense: "ISC"\n\nlast\n\n${DASHES}\n`;

    expect(parseAngularLicences(file).map((c) => [c.name, c.text])).toEqual([
      ['ruled', `above\n${DASHES}\nbelow`],
      ['next', 'last'],
    ]);
  });

  it('finds nothing in an HTML page', () => {
    expect(
      parseAngularLicences('<!doctype html><html><body></body></html>'),
    ).toEqual([]);
  });
});

describe('ThirdPartyLicencesService', () => {
  afterEach(() => vi.unstubAllGlobals());
  const service = new ThirdPartyLicencesService();

  it('loads the bundled file', async () => {
    answer(FILE);

    const result = await service.load();

    expect(result.kind).toBe('loaded');
    expect(result.kind === 'loaded' && result.components).toHaveLength(3);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe(
      new URL('3rdpartylicenses.txt', document.baseURI).href,
    );
  });

  it('reports a build without the file as absent', async () => {
    answer('Not found', 404);
    expect(await service.load()).toEqual({ kind: 'absent' });
  });

  it('reports the app shell answered for the file as absent', async () => {
    answer('<!doctype html><html><body><trn-root></trn-root></body></html>');
    expect(await service.load()).toEqual({ kind: 'absent' });
  });

  it('reports a failed request as failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('offline');
      }),
    );
    expect(await service.load()).toEqual({ kind: 'failed' });

    answer('oops', 500);
    expect(await service.load()).toEqual({ kind: 'failed' });
  });

  it('joins the texts of a native component and drops one it cannot read', async () => {
    serve({ [ANGULAR]: FILE, [NATIVE]: NATIVE_FILE });

    const result = await service.load();

    if (result.kind !== 'loaded') throw new Error(result.kind);
    expect(result.appIncluded).toBe(true);
    expect(result.components.map((c) => `${c.group}/${c.name}`)).toEqual([
      'app/rxjs',
      'app/tslib',
      'app/@matrix-org/matrix-sdk-crypto-wasm',
      'crypto/serde',
      'desktop/Chromium',
    ]);
    expect(result.components[3]).toEqual({
      name: 'serde',
      version: '1.0.229',
      license: 'MIT OR Apache-2.0',
      group: 'crypto',
      source: 'https://github.com/serde-rs/serde',
      text: `Apache text\n\n${'-'.repeat(40)}\n\nMIT text`,
    });
  });

  it('lists hand-kept data the app ships with the app packages', async () => {
    const data = { name: 'emoji', license: 'MIT', group: 'app', texts: ['a'] };
    serve({
      [ANGULAR]: FILE,
      [NATIVE]: JSON.stringify({ texts: { a: 'MIT' }, components: [data] }),
    });

    const result = await service.load();

    if (result.kind !== 'loaded') throw new Error(result.kind);
    expect(result.components.at(-1)).toMatchObject({
      name: 'emoji',
      group: 'app',
      text: 'MIT',
    });
  });

  it('gives an app component its version and source link', async () => {
    serve({
      [ANGULAR]: FILE,
      [PACKAGES]: JSON.stringify({
        rxjs: { version: '7.8.2', source: 'https://github.com/ReactiveX/rxjs' },
        tslib: { version: 2, source: 'javascript:alert(1)' },
      }),
    });

    const result = await service.load();

    if (result.kind !== 'loaded') throw new Error(result.kind);
    expect(result.components[0]).toMatchObject({
      name: 'rxjs',
      version: '7.8.2',
      source: 'https://github.com/ReactiveX/rxjs',
    });
    expect(result.components[1].version).toBeUndefined();
    expect(result.components[1].source).toBeUndefined();
  });

  it('keeps the list when the versions file is missing or broken', async () => {
    serve({ [ANGULAR]: FILE, [PACKAGES]: '<!doctype html>' });
    expect((await service.load()).kind).toBe('loaded');

    serve({ [ANGULAR]: FILE, [PACKAGES]: 500 });
    expect((await service.load()).kind).toBe('loaded');
  });

  it('says the app packages are not included when only the native data is', async () => {
    serve({ [NATIVE]: NATIVE_FILE });

    const result = await service.load();

    expect(result).toMatchObject({ kind: 'loaded', appIncluded: false });
  });

  it('fails when the native data cannot be fetched', async () => {
    serve({ [ANGULAR]: FILE, [NATIVE]: 503 });
    expect(await service.load()).toEqual({ kind: 'failed' });
  });

  it("reads Trinity's own licence, or nothing when it is not the licence", async () => {
    answer('MIT License\n\nCopyright (c) Trinity');
    expect(await service.trinityLicence()).toBe(
      'MIT License\n\nCopyright (c) Trinity',
    );
    // Capacitor answers a path without an extension with the app shell.
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toMatch(
      /\/assets\/licences\/trinity\.txt$/,
    );

    answer('<!doctype html>');
    expect(await service.trinityLicence()).toBeNull();

    answer('gone', 404);
    expect(await service.trinityLicence()).toBeNull();
  });
});
