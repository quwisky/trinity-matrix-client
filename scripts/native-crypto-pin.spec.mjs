import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  checkNativeCryptoPin,
  snapshotWasmLock,
} from './native-crypto-pin.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

const manifest = (
  wasm,
  crypto = '=0.19.1',
  common = crypto,
  sqlite = crypto,
  ahead = [],
) => `
[package.metadata.trinity.wasm-pin]
matrix-sdk-crypto-wasm = "${wasm}"
matrix-sdk-crypto = "0.19.1"
ahead = [
${ahead.map((entry) => `  "${entry}", # RUSTSEC-0000-0000`).join('\n')}
]

[dependencies]
matrix-sdk-common = { version = "${common}", features = ["x"] }
matrix-sdk-crypto = { version = "${crypto}", default-features = false, features = [
  "y",
] }
matrix-sdk-sqlite = { version = "${sqlite}", default-features = false }
`;
const lock = (version, extra = '') => `
[[package]]
name = "matrix-sdk-crypto"
version = "${version}"

[[package]]
name = "vodozemac"
version = "0.11.0"
${extra}`;
const wasmLock = (wasm = '18.9.0') =>
  JSON.stringify({
    'matrix-sdk-crypto-wasm': wasm,
    packages: ['matrix-sdk-crypto@0.19.1', 'vodozemac@0.11.0', 'zeroize@1.9.0'],
  });
const packageJson = (wasm) =>
  JSON.stringify({
    dependencies: { '@matrix-org/matrix-sdk-crypto-wasm': wasm },
  });
const facadeJson = (...aliases) =>
  JSON.stringify({
    dependencies: Object.fromEntries(
      aliases.map((version, index) => [
        `@matrix-org/matrix-sdk-crypto-wasm-real${index || ''}`,
        `npm:@matrix-org/matrix-sdk-crypto-wasm@${version}`,
      ]),
    ),
  });
const check = ({
  wasm = '18.9.0',
  facade = facadeJson('18.9.0'),
  sdk = '18.9.0',
  recorded = '18.9.0',
  crypto,
  common,
  sqlite,
  locked = '0.19.1',
  extra,
  ahead,
  snapshot = wasmLock(),
} = {}) =>
  checkNativeCryptoPin({
    packageJson: packageJson(wasm),
    facadePackageJson: facade,
    jsSdkPackageJson: packageJson(sdk),
    cargoToml: manifest(recorded, crypto, common, sqlite, ahead),
    cargoLock: lock(locked, extra),
    wasmLock: snapshot,
  });

describe('native crypto pin', () => {
  it('holds for the repository', () => {
    expect(
      checkNativeCryptoPin({
        packageJson: read('package.json'),
        facadePackageJson: read('libs/native/crypto-backend/package.json'),
        jsSdkPackageJson: read('node_modules/matrix-js-sdk/package.json'),
        cargoToml: read('native/crypto/Cargo.toml'),
        cargoLock: read('native/crypto/Cargo.lock'),
        wasmLock: read('native/crypto/wasm-lock.json'),
      }),
    ).toEqual([]);
  });

  it('accepts matching pins', () => {
    expect(check()).toEqual([]);
  });

  it('fails when the WASM package moves without the crate', () => {
    expect(
      check({ wasm: '18.10.0', facade: facadeJson('18.10.0'), sdk: '18.10.0' }),
    ).toEqual([
      expect.stringContaining(
        'package.json has @matrix-org/matrix-sdk-crypto-wasm 18.10.0',
      ),
    ]);
  });

  it('fails when the facade re-exports another WASM version', () => {
    expect(check({ facade: facadeJson('18.9.2') })).toEqual([
      'libs/native/crypto-backend/package.json re-exports @matrix-org/matrix-sdk-crypto-wasm 18.9.2, but package.json has 18.9.0: move them together',
    ]);
  });

  it('fails when the facade has no single npm: alias of the WASM package', () => {
    expect(check({ facade: facadeJson() })).toEqual([
      expect.stringContaining('exactly one npm: alias; found 0'),
    ]);
    expect(check({ facade: facadeJson('18.9.0', '18.9.0') })).toEqual([
      expect.stringContaining('exactly one npm: alias; found 2'),
    ]);
  });

  it('fails when matrix-js-sdk pins another WASM version than the override gives it', () => {
    // A matrix-js-sdk bump alone: pnpm still links the facade, so the SDK would run on 18.9.0.
    expect(check({ sdk: '18.9.2' })).toEqual([
      expect.stringContaining(
        'the installed matrix-js-sdk pins @matrix-org/matrix-sdk-crypto-wasm 18.9.2, but package.json has 18.9.0',
      ),
    ]);
    expect(check({ sdk: '^18.9.0' })).toHaveLength(1);
  });

  it('fails when the crate moves without the WASM package', () => {
    expect(check({ crypto: '=0.20.0', locked: '0.20.0' })).toEqual([
      expect.stringContaining('matrix-sdk-crypto'),
      expect.stringContaining('matrix-sdk-common'),
      expect.stringContaining('matrix-sdk-sqlite'),
      expect.stringContaining('Cargo.lock resolves matrix-sdk-crypto'),
      expect.stringContaining('matrix-sdk-crypto 0.20.0'),
    ]);
  });

  it('fails when the matrix-sdk crates disagree or are not exact', () => {
    expect(check({ sqlite: '=0.19.2' })).toEqual([
      expect.stringContaining('matrix-sdk-sqlite'),
    ]);
    expect(
      check({ crypto: '0.19.1', common: '=0.19.1', sqlite: '=0.19.1' }),
    ).toEqual([expect.stringContaining('matrix-sdk-crypto')]);
  });

  it('fails when Cargo.lock resolves another matrix-sdk-crypto', () => {
    expect(check({ locked: '0.19.2' })).toEqual([
      expect.stringContaining('Cargo.lock resolves matrix-sdk-crypto'),
      expect.stringContaining('matrix-sdk-crypto 0.19.2'),
    ]);
  });

  it('fails when a crate both locks share has another version than in WASM', () => {
    const zeroize = '\n[[package]]\nname = "zeroize"\nversion = "1.9.1"\n';
    expect(check({ extra: zeroize })).toEqual([
      'native/crypto/Cargo.lock has zeroize 1.9.1, the WASM 18.9.0 lock has 1.9.0',
    ]);
    const onlyOurs = '\n[[package]]\nname = "rusqlite"\nversion = "0.40.2"\n';
    expect(check({ extra: onlyOurs })).toEqual([]);
  });

  it('lets a crate listed as ahead differ, and fails a listed crate that is not ahead', () => {
    const zeroize = '\n[[package]]\nname = "zeroize"\nversion = "1.9.1"\n';
    expect(check({ extra: zeroize, ahead: ['zeroize@1.9.1'] })).toEqual([]);
    // Another version than the listed one is still a mismatch, and the entry is stale.
    expect(check({ extra: zeroize, ahead: ['zeroize@1.9.2'] })).toEqual([
      'native/crypto/Cargo.toml lists zeroize@1.9.2 as ahead of the WASM lock, but it is not: drop it',
      'native/crypto/Cargo.lock has zeroize 1.9.1, the WASM 18.9.0 lock has 1.9.0',
    ]);
    // The WASM release caught up.
    expect(check({ ahead: ['vodozemac@0.11.0'] })).toEqual([
      expect.stringContaining('vodozemac@0.11.0 as ahead'),
    ]);
  });

  it('fails when WASM is built on a git commit and the crate on the release of that number', () => {
    const revision = 'a'.repeat(40);
    const fromGit = (commit, query = '') =>
      lock('0.19.1').replace(
        'version = "0.19.1"',
        `version = "0.19.1"\nsource = "git+https://github.com/matrix-org/matrix-rust-sdk${query}#${commit}"`,
      );
    const snapshot = snapshotWasmLock(fromGit(revision), '18.9.0', 'abc');
    const checkLock = (cargoLock) =>
      checkNativeCryptoPin({
        packageJson: packageJson('18.9.0'),
        facadePackageJson: facadeJson('18.9.0'),
        jsSdkPackageJson: packageJson('18.9.0'),
        cargoToml: manifest('18.9.0'),
        cargoLock,
        wasmLock: snapshot,
      });

    expect(checkLock(lock('0.19.1'))).toEqual([
      `native/crypto/Cargo.lock has matrix-sdk-crypto 0.19.1, the WASM 18.9.0 lock has 0.19.1 git+https://github.com/matrix-org/matrix-rust-sdk#${revision}`,
    ]);
    expect(checkLock(fromGit('b'.repeat(40)))).toHaveLength(1);
    // The two manifests may name the same commit differently.
    expect(checkLock(fromGit(revision, '?rev=aaaaaaa'))).toEqual([]);
  });

  it('fails when the WASM lock snapshot is for another release', () => {
    expect(check({ snapshot: wasmLock('18.8.0') })).toEqual([
      expect.stringContaining('wasm-lock.json is for 18.8.0'),
    ]);
  });

  it('snapshots every package of a WASM Cargo.lock', () => {
    expect(
      JSON.parse(snapshotWasmLock(lock('0.19.1', ''), '18.9.0', 'abc')),
    ).toEqual({
      'matrix-sdk-crypto-wasm': '18.9.0',
      commit: 'abc',
      packages: ['matrix-sdk-crypto@0.19.1', 'vodozemac@0.11.0'],
    });
  });
});
