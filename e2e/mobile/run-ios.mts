import { execFile, spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { E2EInvocation } from '../support/invocation.mts';
import { e2eArtifactPath } from '../support/playwright-config.mts';
import { MOBILE_IOS_SUITE } from '../support/host-suites.mts';
import {
  DEFAULT_IOS_DEVICE,
  DEFAULT_IOS_RUNTIME,
  parseSimulators,
  selectSimulator,
  type Simulator,
} from './simulator.mts';
import { DATA, STATE_DIR } from '../support/homeserver/paths.mjs';
import { nativePaths } from '../support/homeserver/native.mts';
import { copyHomeserverLogs } from './support/artifacts.mts';
import { APP_PACKAGE } from './support/session.mts';
import {
  commandSignal,
  isCleaningUp,
  run,
  startMobileRun,
  workspaceRoot,
} from './support/runner.mts';

const exec = promisify(execFile);
/** Where trinity-ios:build-e2e leaves the ad-hoc signed simulator app. */
const appPath = join(
  workspaceRoot,
  'dist/ios-native/DerivedData/Build/Products/Debug-iphonesimulator/App.app',
);

let simulator: Simulator | undefined;
const runStarted = new Date();
const pad = (n: number): string => String(n).padStart(2, '0');
const logStart = `${runStarted.getFullYear()}-${pad(runStarted.getMonth() + 1)}-${pad(runStarted.getDate())} ${pad(runStarted.getHours())}:${pad(runStarted.getMinutes())}:${pad(runStarted.getSeconds())}`;

let ownsBoot = false;

const artifactsDir = (): string =>
  e2eArtifactPath(
    MOBILE_IOS_SUITE.targetProject,
    MOBILE_IOS_SUITE.id,
    'host-output',
  );

async function simctlWithin(
  cleanupTimeout: number,
  args: string[],
): Promise<string> {
  const { stdout } = await exec('xcrun', ['simctl', ...args], {
    cwd: workspaceRoot,
    maxBuffer: 50 * 1024 * 1024,
    signal: commandSignal(),
    timeout: isCleaningUp() ? cleanupTimeout : undefined,
  });
  return stdout.trim();
}

const simctl = (...args: string[]): Promise<string> =>
  simctlWithin(30_000, args);

/** execFile errors carry the child's output; keep it, not just "Command failed". */
function failureText(error: unknown): string {
  const { stdout = '', stderr = '' } = error as {
    stdout?: string;
    stderr?: string;
  };
  return `${String(error)}\n${stdout}\n${stderr}`;
}

/** The pinned device, a booted one first. */
async function selectDevice(): Promise<Simulator> {
  const chosen = selectSimulator(
    parseSimulators(await simctl('list', '-j', 'devices', 'available')),
    {
      device: process.env['TRINITY_IOS_DEVICE'] ?? DEFAULT_IOS_DEVICE,
      runtime: process.env['TRINITY_IOS_RUNTIME'] ?? DEFAULT_IOS_RUNTIME,
      udid: process.env['TRINITY_IOS_UDID'],
    },
  );
  simulator = chosen;
  console.log(
    `[mobile] iOS Simulator: ${chosen.name} (${chosen.runtime}) ${chosen.udid}`,
  );
  return chosen;
}

/** Boot the device only if nobody else has, even while the builds ran. */
async function ensureBooted(udid: string): Promise<void> {
  const devices = parseSimulators(
    await simctl('list', '-j', 'devices', 'available'),
  );
  if (!devices.find((device) => device.udid === udid)?.booted) {
    await simctl('boot', udid);
    ownsBoot = true;
  }
  await simctl('bootstatus', udid, '-b');
}

async function main(invocation: E2EInvocation): Promise<void> {
  const prebuilt = process.env['TRINITY_E2E_PREBUILT_WWW'] === '1';
  if (process.env['CI'] && !prebuilt) {
    throw new Error('iOS CI requires the verified prebuilt renderer');
  }
  const caddyRoot = invocation.descriptor.homeserver?.caddyRoot;
  if (!caddyRoot) {
    throw new Error(
      'iOS E2E needs the native homeserver runtime: set TRINITY_E2E_HOMESERVER=synapse ' +
        'and TRINITY_E2E_HOMESERVER_RUNTIME=native',
    );
  }
  const { udid } = await selectDevice();
  if (!prebuilt) {
    await run('pnpm', ['exec', 'nx', 'run', 'trinity:build']);
    await run(process.execPath, [
      'scripts/web-bundle-manifest.mjs',
      'write',
      'www',
    ]);
  }
  // sync-prebuilt verifies www against the manifest before and after `cap sync ios`.
  if (process.env['TRINITY_IOS_PREBUILT_APP'] !== '1') {
    await run('pnpm', ['exec', 'nx', 'run', 'trinity-ios:build-e2e']);
  }
  await run(process.execPath, ['scripts/setup-appium.mjs', 'xcuitest']);
  // Only now: builds next to a booted Simulator have timed out or hung on the hosted Mac.
  await ensureBooted(udid);
  await simctl('install', udid, appPath);
  // WKWebView has no certificate-bypass hook: trust this run's Caddy CA in the Simulator.
  await simctl('keychain', udid, 'add-root-cert', caddyRoot);
  process.env['TRINITY_IOS_UDID'] = udid;
  process.env['TRINITY_IOS_APP'] = appPath;
  mkdirSync(artifactsDir(), { recursive: true });
  // Keychain access needs entitlements; keep the evidence whatever the next run does.
  // Simulator builds embed them in the Mach-O __TEXT,__entitlements section, which
  // codesign does not print, so read both.
  const inspect = async (file: string, args: string[]): Promise<string> => {
    try {
      const { stdout, stderr } = await exec(file, args, {
        signal: commandSignal(),
      });
      return stdout + stderr;
    } catch (error) {
      return String(error);
    }
  };
  writeFileSync(
    join(artifactsDir(), 'app-codesign.txt'),
    [
      '# codesign -d --entitlements :-',
      await inspect('codesign', ['-d', '--entitlements', ':-', appPath]),
      '# otool -s __TEXT __entitlements',
      await inspect('xcrun', [
        'otool',
        '-s',
        '__TEXT',
        '__entitlements',
        join(appPath, 'App'),
      ]),
    ].join('\n'),
  );
  process.env['APPIUM_HOME'] = join(workspaceRoot, '.appium');
  await run('pnpm', [
    'exec',
    'wdio',
    'run',
    'e2e/mobile/wdio.ios.conf.mts',
    ...process.argv.slice(2),
  ]);
}

async function captureDiagnostics(): Promise<void> {
  const outputDirectory = artifactsDir();
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(
    join(outputDirectory, 'runner-state.json'),
    `${JSON.stringify({ simulator: simulator ?? null, ownsBoot, appPath }, null, 2)}\n`,
  );
  // stop.mjs deletes ./data at teardown; the runner scrubs host-output afterwards.
  const paths = nativePaths(STATE_DIR, DATA);
  copyHomeserverLogs(
    [...Object.values(paths.logs), paths.homeserverLog, paths.caddyAccessLog],
    outputDirectory,
  );
  if (!simulator) return;
  const { udid } = simulator;
  const capture = async (
    file: string,
    args: string[],
    cleanupTimeout = 30_000,
  ): Promise<void> => {
    try {
      writeFileSync(
        join(outputDirectory, file),
        `${await simctlWithin(cleanupTimeout, args)}\n`,
      );
    } catch (error) {
      writeFileSync(join(outputDirectory, file), failureText(error));
    }
  };
  // Most telling first: after the CI timeout's SIGINT, teardown has until SIGKILL.
  copyCrashReports(outputDirectory);
  // The whole run's WebContent lifecycle: syslog-tail covers only the last minutes.
  await logShow(
    'webkit-process.log',
    udid,
    [
      '--start',
      logStart,
      '--predicate',
      '(process == "App" AND subsystem == "com.apple.WebKit" AND category IN {"Process", "ProcessSuspension", "Loading"}) OR (process == "com.apple.WebKit.WebContent" AND messageType >= 16) OR (process == "runningboardd" AND composedMessage CONTAINS "WebContent")',
    ],
    150_000,
  );
  await logShow(
    'syslog-tail.txt',
    udid,
    [
      '--last',
      '10m',
      '--predicate',
      'process == "App" OR process BEGINSWITH "com.apple.WebKit" OR subsystem == "com.apple.network"',
    ],
    120_000,
  );
  await capture('devices.json', ['list', '-j', 'devices']);
  await capture('app-container.txt', [
    'get_app_container',
    udid,
    APP_PACKAGE,
    'data',
  ]);
}

/**
 * `log show` over the Simulator, written straight to a file: its output can exceed any
 * in-memory buffer. One argv element for the predicate (no shell).
 */
async function logShow(
  file: string,
  udid: string,
  args: string[],
  cleanupTimeout: number,
): Promise<void> {
  const out = openSync(join(artifactsDir(), file), 'w');
  try {
    await new Promise<void>((resolve) => {
      const child = spawn(
        'xcrun',
        ['simctl', 'spawn', udid, 'log', 'show', '--style', 'compact', ...args],
        {
          stdio: ['ignore', out, out],
          signal: commandSignal(),
          timeout: isCleaningUp() ? cleanupTimeout : undefined,
        },
      );
      child.once('error', () => resolve());
      child.once('close', () => resolve());
    });
  } finally {
    closeSync(out);
  }
}

/** Every crash report the host wrote during this run, such as a WebContent crash. */
function copyCrashReports(outputDirectory: string): void {
  const dir = join(homedir(), 'Library/Logs/DiagnosticReports');
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(dir, entry.name);
    try {
      if (statSync(file).mtime < runStarted) continue;
      copyFileSync(file, join(outputDirectory, `crash-${entry.name}.txt`));
    } catch {
      // A report removed or unreadable mid-copy must not cost the rest.
    }
  }
}

async function releaseDevice(): Promise<void> {
  await captureDiagnostics().catch(() => undefined);
  if (!simulator) return;
  await simctl('terminate', simulator.udid, APP_PACKAGE).catch(() => undefined);
  if (ownsBoot) await simctl('shutdown', simulator.udid).catch(() => undefined);
}

// The iOS Simulator drops keystrokes typed into the Safari view, so Dex's login form
// cannot be filled reliably; its mock connector signs in without a form. This reaches the
// homeserver only when this runner starts it; under the suite runner (pnpm e2e:mobile:ios)
// it is already up, so the iOS nightly sets the variable in its workflow environment.
process.env['TRINITY_E2E_SSO_PROVIDER'] ??= 'mock';

startMobileRun({
  platform: 'iOS',
  resources: ['homeserver', 'ios-simulator'],
  artifactsDir,
  main,
  releaseDevice,
});
