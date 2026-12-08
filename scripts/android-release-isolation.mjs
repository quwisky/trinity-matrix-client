/**
 * Checks the native contents of an Android release package (APK or AAB). Always: native code
 * for exactly the expected ABIs (`--abis=a,b`, or TRINITY_ANDROID_ABIS as for the Gradle build;
 * by default arm64-v8a, what a release for distribution ships), and no debug-only crypto code
 * (the retired TrinityCryptoDebug plugin), `libtrinity_crypto.so` for every one of those ABIs,
 * and the TrinityCrypto plugin.
 *
 * Usage: node scripts/android-release-isolation.mjs [--abis=a,b] <app-release.aab|apk> ...
 */
import { execFileSync } from 'node:child_process';

const NATIVE_LIBRARY = 'libtrinity_crypto.so';
const LIBRARY = /^(?:base\/)?lib\/([^/]+)\/([^/]+\.so)$/;
// Dex files keep class names and annotation strings as plain text.
const DEBUG_MARKERS = [
  'dev/trinityproject/trinity/cryptodebug/',
  'TrinityCryptoDebug',
];
const PLUGIN_MARKER = 'Ldev/trinityproject/trinity/crypto/TrinityCryptoPlugin;';
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;

function unzip(args, encoding) {
  return execFileSync('unzip', args, { encoding, maxBuffer: MAX_ENTRY_BYTES });
}

/** The ABIs a release for distribution ships (android/variables.gradle). */
export const DISTRIBUTION_ABIS = ['arm64-v8a'];

/** The ABIs a release build with this environment ships, as android/variables.gradle reads them. */
export function abisFromEnv(env = process.env) {
  const abis = (env['TRINITY_ANDROID_ABIS'] ?? '')
    .split(',')
    .map((abi) => abi.trim())
    .filter(Boolean);
  return abis.length > 0 ? abis : DISTRIBUTION_ABIS;
}

/** What is wrong with the package's crypto contents; throws when it holds no dex file at all. */
export function cryptoPackageProblems(
  packagePath,
  { abis = DISTRIBUTION_ABIS } = {},
) {
  const entries = unzip(['-Z1', packagePath], 'utf8')
    .split('\n')
    .filter(Boolean);
  const dexFiles = entries.filter((entry) => entry.endsWith('.dex'));
  if (dexFiles.length === 0)
    throw new Error(`${packagePath} holds no dex file; is it an APK or AAB?`);
  const problems = [];
  const libraries = new Map();
  for (const entry of entries) {
    const match = LIBRARY.exec(entry);
    if (!match) continue;
    const [, abi, library] = match;
    libraries.set(abi, [...(libraries.get(abi) ?? []), library]);
  }
  for (const abi of [...libraries.keys()].sort())
    if (!abis.includes(abi))
      problems.push(`native code for ${abi}, which is not shipped`);
  for (const abi of abis)
    if (!libraries.has(abi)) problems.push(`no native code for ${abi}`);
  let plugin = false;
  for (const entry of dexFiles) {
    const dex = unzip(['-p', packagePath, entry]);
    for (const marker of DEBUG_MARKERS)
      if (dex.includes(marker)) problems.push(`${entry} contains ${marker}`);
    plugin ||= dex.includes(PLUGIN_MARKER);
  }
  for (const abi of abis)
    if (!(libraries.get(abi) ?? []).includes(NATIVE_LIBRARY))
      problems.push(`no ${NATIVE_LIBRARY} for ${abi}`);
  if (!plugin) problems.push('no TrinityCrypto plugin in any dex file');
  return problems;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const abiFlag = args.find((arg) => arg.startsWith('--abis='));
  const packages = args.filter((arg) => arg !== abiFlag);
  if (
    packages.length === 0 ||
    packages.some((arg) => arg.startsWith('--')) ||
    (abiFlag && !/^--abis=[\w-]+(,[\w-]+)*$/.test(abiFlag))
  )
    throw new Error(
      'Usage: node scripts/android-release-isolation.mjs [--abis=a,b] <app-release.aab|apk> ...',
    );
  const abis = abiFlag
    ? abiFlag.slice('--abis='.length).split(',')
    : abisFromEnv();
  let failed = false;
  for (const path of packages) {
    const problems = cryptoPackageProblems(path, { abis });
    if (problems.length > 0) {
      failed = true;
      console.error(
        `${path} (ABIs ${abis.join(', ')}):\n  ${problems.join('\n  ')}`,
      );
    } else {
      console.log(
        `${path}: native code for ${abis.join(', ')} only, native crypto packaged for each, no debug-only crypto code.`,
      );
    }
  }
  process.exitCode = failed ? 1 : 0;
}
