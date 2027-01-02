// Probes this machine for what the selected E2E suites need (e2e-suite-registry.mjs runs them).
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_IOS_DEVICE,
  DEFAULT_IOS_RUNTIME,
  parseSimulators,
  selectSimulator,
} from '../e2e/mobile/simulator.mts';

const workspaceRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

const runCommand = (command, args, options = {}) =>
  spawnSync(command, args, {
    cwd: workspaceRoot,
    env: { ...process.env, NX_DAEMON: 'false' },
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
  });

const executableExists = (name, execute = runCommand) =>
  execute('sh', ['-c', 'command -v "$1"', 'sh', name], { capture: true })
    .status === 0;

const playwrightExecutableExists = async (
  engineName,
  fileExists = existsSync,
) => {
  const playwright = await import('@playwright/test');
  return fileExists(playwright[engineName].executablePath());
};

const fileIsReadWriteAccessible = (path) => {
  try {
    accessSync(path, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

export const checkPrerequisites = async (
  suites,
  {
    execute = runCommand,
    environment = process.env,
    platform = process.platform,
    fileExists = existsSync,
    fileAccessible = fileIsReadWriteAccessible,
    fetchDiscovery = fetch,
    playwrightExists = playwrightExecutableExists,
  } = {},
) => {
  const prerequisites = new Set(
    suites.flatMap(({ prerequisites: required }) => required),
  );
  const failures = [];
  const androidSdkRoot =
    environment['ANDROID_HOME'] ?? environment['ANDROID_SDK_ROOT'];
  const adbCommand = androidSdkRoot
    ? join(androidSdkRoot, 'platform-tools/adb')
    : 'adb';
  const emulatorCommand = androidSdkRoot
    ? join(androidSdkRoot, 'emulator/emulator')
    : 'emulator';

  if (prerequisites.has('docker')) {
    const result = execute('docker', ['info'], { capture: true });
    if (result.status !== 0) failures.push('Docker daemon is unavailable');
  }
  if (prerequisites.has('android-sdk')) {
    if (
      !androidSdkRoot ||
      !fileExists(adbCommand) ||
      !fileExists(emulatorCommand)
    ) {
      failures.push(
        'ANDROID_HOME or ANDROID_SDK_ROOT must contain platform-tools/adb and emulator/emulator',
      );
    }
  }
  if (prerequisites.has('java-21')) {
    const result = execute('java', ['-version'], { capture: true });
    const version = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (
      result.status !== 0 ||
      !/(?:java|openjdk) version "21(?:\.|\")/i.test(version)
    ) {
      failures.push('JDK 21 is unavailable');
    }
  }
  if (
    prerequisites.has('kvm') &&
    platform === 'linux' &&
    !fileAccessible('/dev/kvm')
  ) {
    failures.push('/dev/kvm is not read/write accessible');
  }
  if (prerequisites.has('android-avd')) {
    const adbResult = execute(adbCommand, ['devices'], { capture: true });
    const devices =
      adbResult.stdout
        ?.split('\n')
        .slice(1)
        .filter((line) => /\sdevice$/.test(line))
        .map((line) => line.split(/\s+/, 1)[0]) ?? [];
    const requestedSerial = environment['TRINITY_ANDROID_SERIAL'];
    const matchesAndroidProfile = (serial) => {
      const property = (name) => {
        const result = execute(
          adbCommand,
          ['-s', serial, 'shell', 'getprop', name],
          { capture: true },
        );
        return result.status === 0 ? result.stdout?.trim() : undefined;
      };
      // Any ABI: CI boots x86_64 and Apple-silicon hosts can only boot arm64-v8a.
      return (
        property('ro.kernel.qemu') === '1' &&
        property('ro.build.version.sdk') === '36'
      );
    };
    const hasRequestedDevice = requestedSerial
      ? devices.includes(requestedSerial) &&
        matchesAndroidProfile(requestedSerial)
      : false;
    const canonicalDevices = requestedSerial
      ? []
      : devices.filter((serial) => {
          if (!serial.startsWith('emulator-')) return false;
          const result = execute(
            adbCommand,
            ['-s', serial, 'emu', 'avd', 'name'],
            { capture: true },
          );
          return (
            result.status === 0 &&
            result.stdout?.split(/\r?\n/, 1)[0]?.trim() === 'Trinity_API_36'
          );
        });
    const hasCanonicalDevice = canonicalDevices.some((serial) =>
      matchesAndroidProfile(serial),
    );
    const avdResult = execute(emulatorCommand, ['-list-avds'], {
      capture: true,
    });
    const canStartCanonicalAvd =
      avdResult.stdout?.split('\n').includes('Trinity_API_36') &&
      canonicalDevices.length === 0;
    if (
      adbResult.status !== 0 ||
      (requestedSerial
        ? !hasRequestedDevice
        : !hasCanonicalDevice && !canStartCanonicalAvd)
    ) {
      failures.push(
        requestedSerial
          ? `Android device ${requestedSerial} is not an online API 36 emulator`
          : 'no validated API 36 emulator or startable Trinity_API_36 AVD is available',
      );
    }
  }
  if (prerequisites.has('macos') && platform !== 'darwin') {
    failures.push('macOS is required');
  }
  if (
    prerequisites.has('xcode') &&
    execute('xcodebuild', ['-version'], { capture: true }).status !== 0
  ) {
    failures.push('Xcode is unavailable');
  }
  if (prerequisites.has('ios-simulator')) {
    const result = execute(
      'xcrun',
      ['simctl', 'list', '-j', 'devices', 'available'],
      {
        capture: true,
      },
    );
    try {
      if (result.status !== 0) throw new Error('xcrun simctl is unavailable');
      selectSimulator(parseSimulators(result.stdout ?? ''), {
        device: environment['TRINITY_IOS_DEVICE'] ?? DEFAULT_IOS_DEVICE,
        runtime: environment['TRINITY_IOS_RUNTIME'] ?? DEFAULT_IOS_RUNTIME,
        udid: environment['TRINITY_IOS_UDID'],
      });
    } catch (error) {
      failures.push(
        `iOS simulator unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (prerequisites.has('electron')) {
    const electronPackage = new URL(
      '../electron/node_modules/electron/package.json',
      import.meta.url,
    );
    if (!fileExists(electronPackage)) {
      failures.push('Electron dependencies are not installed');
    }
  }
  if (
    prerequisites.has('xvfb') &&
    platform === 'linux' &&
    !environment['DISPLAY'] &&
    !executableExists('xvfb-run', execute)
  ) {
    failures.push('xvfb-run is unavailable on headless Linux');
  }
  for (const [requirement, engine] of [
    ['playwright-chromium', 'chromium'],
    ['playwright-firefox', 'firefox'],
    ['playwright-webkit', 'webkit'],
  ]) {
    if (
      prerequisites.has(requirement) &&
      !(await playwrightExists(engine, fileExists))
    ) {
      failures.push(`${engine} is not installed for this Playwright version`);
    }
  }
  if (prerequisites.has('network')) {
    try {
      const response = await fetchDiscovery(
        'https://matrix.org/.well-known/matrix/client',
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!response.ok) failures.push('matrix.org discovery is unavailable');
    } catch {
      failures.push('public network discovery is unavailable');
    }
  }

  return failures;
};
