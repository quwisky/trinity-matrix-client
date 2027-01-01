import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

// e2e/electron/support → repo root.
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const electronDir = path.join(repoRoot, 'electron');
const mainEntry = path.join(electronDir, 'dist', 'main.js');

/**
 * Resolve the Electron executable. The `electron` package lives in `electron/`
 * (its own package.json), not the workspace root, and when required it returns the
 * path to the downloaded binary — so resolve it from there.
 */
function electronExecutable(): string {
  const requireFromElectron = createRequire(
    path.join(electronDir, 'package.json'),
  );
  return requireFromElectron('electron') as unknown as string;
}

const liveApps = new Set<ElectronApplication>();
const events: string[] = [];

function record(line: string): void {
  events.push(`${new Date().toISOString()} ${line.trimEnd()}`);
  // ponytail: one rolling buffer per worker; a failure attaches its tail, not a per-test slice.
  if (events.length > 1000) events.shift();
}

function watchWindow(page: Page): void {
  record(`[window] ${page.url()}`);
  page.on('console', (message) =>
    record(`[console.${message.type()}] ${message.text()}`),
  );
  page.on('pageerror', (error) =>
    record(`[pageerror] ${error.stack ?? error.message}`),
  );
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) record(`[navigated] ${frame.url()}`);
  });
  page.on('crash', () => record('[crash] renderer process crashed'));
  page.on('close', () => record('[window closed]'));
}

/** Recent main-process output, renderer console and navigation, plus every open window. */
export async function electronDiagnostics(): Promise<string> {
  const windows = await Promise.all(
    [...liveApps]
      .flatMap((app) => app.windows())
      .map(async (page) => {
        const html = await page
          .content()
          .catch((error: unknown) => `<content unavailable: ${String(error)}>`);
        return `--- window ${page.url()}\n${html}`;
      }),
  );
  return [...events.slice(-300), '', ...windows].join('\n');
}

/** Allocate a profile path a journey can retain across Electron process restarts. */
export function createElectronProfile(): string {
  return mkdtempSync(path.join(tmpdir(), 'trinity-e2e-'));
}

/** Launch the built Trinity desktop app with an isolated or explicitly retained profile. */
export async function launchApp(
  // The default is a fresh profile so the app starts unauthenticated. A journey may
  // pass one explicitly when it needs to prove behavior across a process restart.
  userDataDir = createElectronProfile(),
): Promise<ElectronApplication> {
  return launch([`--user-data-dir=${userDataDir}`]);
}

/**
 * Launch the app as an installed one starts: it picks its data folder under `configHome` itself
 * and moves an old one. Linux only, where the environment decides that place; elsewhere the run
 * would touch the real data.
 */
export async function launchAppMovingData(
  configHome: string,
): Promise<ElectronApplication> {
  return launch([], movingDataEnvironment(configHome));
}

/** Start the app once more like launchAppMovingData and wait for it to quit by itself. */
export function startCopyThatQuits(configHome: string): Promise<number | null> {
  const copy = spawn(electronExecutable(), [...testSwitches, mainEntry], {
    env: movingDataEnvironment(configHome),
    stdio: 'ignore',
    timeout: 60_000,
  });
  return new Promise((resolve, reject) => {
    copy.once('error', reject);
    copy.once('exit', resolve);
  });
}

function movingDataEnvironment(configHome: string): Record<string, string> {
  if (process.platform !== 'linux') {
    throw new Error('Moving the data folder is only isolated on Linux.');
  }
  return {
    ...(process.env as Record<string, string>),
    XDG_CONFIG_HOME: configHome,
    TRINITY_E2E_MOVE_DATA: '1',
  };
}

const testSwitches = [
  // Required when running as root / in a container (CI); harmless on a desktop.
  // This is the Chromium zygote sandbox flag, NOT the app's webPreferences
  // sandbox (which stays true) — it only affects the test launch.
  '--no-sandbox',
  // Electron E2E uses loopback servers as deterministic remote origins. Disable
  // Chromium's separate local-network permission gate in this test process so
  // those requests reach the app's production CORS interceptor under test.
  '--disable-features=LocalNetworkAccessChecks',
  // Local HTTPS fixtures use a committed test-only certificate. Ignoring its trust
  // status does not disable webSecurity or the CORS checks under test.
  '--ignore-certificate-errors',
];

async function launch(
  profileSwitches: readonly string[],
  env?: Record<string, string>,
): Promise<ElectronApplication> {
  const app = await electron.launch({
    args: [...testSwitches, ...profileSwitches, mainEntry],
    executablePath: electronExecutable(),
    env,
  });
  liveApps.add(app);
  app.on('close', () => liveApps.delete(app));
  app.process().stdout?.on('data', (chunk) => record(`[main] ${chunk}`));
  app.process().stderr?.on('data', (chunk) => record(`[main:err] ${chunk}`));
  app.windows().forEach(watchWindow);
  app.on('window', watchWindow);
  return app;
}
