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
