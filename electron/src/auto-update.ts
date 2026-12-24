import {
  app,
  autoUpdater as electronAutoUpdater,
  ipcMain,
  Menu,
  Notification,
} from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import {
  AppImageUpdater,
  autoUpdater,
  type AppUpdater,
} from 'electron-updater';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appChannel, appIdentity } from './app-identity';
import { t } from './i18n';
import { showMessage } from './message-box';
import { releaseChannel, type ReleaseChannel } from './release-channel';
import {
  checkForUpdates,
  showUpToDate,
  startUpdateChecks,
  updateChecksEnabled,
} from './update-check';
import { getMainWindow, setQuitting } from './window';

/**
 * Self-update for the installs that can replace themselves: the signed macOS app and the
 * Linux AppImage. A new version of the installed channel downloads in the background; the
 * Help menu and a notification then offer "Restart to Update". Nothing restarts the app
 * on its own, though a downloaded update also installs when the user quits. Help → Check
 * for Updates… runs the same check and answers in dialogs.
 *
 * Every other install, a switched-off setting and any updater failure use the notice from
 * update-check.ts instead, which only links to the release page.
 */

/**
 * Platforms whose release artifacts are signed, so an update can be verified. Add 'win32'
 * once the NSIS installer is signed, and upload latest.yml in release.yml with it.
 */
const SELF_UPDATE_PLATFORMS: readonly NodeJS.Platform[] = ['darwin', 'linux'];

/** Homebrew's cask token per channel; see scripts/homebrew-cask.mjs. */
const CASK_TOKEN: Readonly<Record<ReleaseChannel, string>> = {
  stable: 'trinity',
  next: 'trinity@next',
};
/** Homebrew's prefix on Apple Silicon and on Intel; a GUI app cannot ask `brew` for it. */
const HOMEBREW_PREFIXES = ['/opt/homebrew', '/usr/local'];
/**
 * The agent Homebrew names in the quarantine attribute of a cask download, which it copies
 * to every file of the app it installs.
 */
const HOMEBREW_QUARANTINE_AGENT = ';Homebrew Cask;';

export const RESTART_TO_UPDATE_MENU_ID = 'restart-to-update';
export const GET_AUTO_UPDATE_CHANNEL = 'trinity:host:v1:auto-update:get';
export const SET_AUTO_UPDATE_CHANNEL = 'trinity:host:v1:auto-update:set';
const PREFS_FILE = 'auto-update.json';
/** Far longer than any download: a check that never settles must not stop the next one. */
const UPDATER_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** Far longer than macOS needs to check a bundle; after it a click checks afresh. */
const HAND_OFF_PATIENCE_MS = 5 * 60 * 1000;

export interface Install {
  readonly platform: NodeJS.Platform;
  /** Packaged, and TRINITY_DISABLE_UPDATE_CHECK is not set. */
  readonly checksEnabled: boolean;
  /** Runs from an AppImage, the only Linux package that can replace itself. */
  readonly appImage: boolean;
  /** Installed by a Homebrew cask, which `brew upgrade` keeps current. */
  readonly homebrewCask: boolean;
  /**
   * The app may replace its own files: on macOS it sits in an Applications folder (not on
   * the mounted .dmg or translocated), on Linux the AppImage's folder is writable.
   */
  readonly replaceable: boolean;
}

/** Whether this install replaces itself; the others only announce a new version. */
export function selfUpdates(install: Install): boolean {
  if (
    !install.checksEnabled ||
    !install.replaceable ||
    !SELF_UPDATE_PLATFORMS.includes(install.platform)
  ) {
    return false;
  }
  // A .deb belongs to the package manager.
  if (install.platform === 'linux') return install.appImage;
  if (install.platform === 'darwin') return !install.homebrewCask;
  return true;
}

/** Where an install can show that Homebrew made it; the defaults read this machine. */
export interface HomebrewTraces {
  readonly exists: (file: string) => boolean;
  /** HOMEBREW_PREFIX, which only an app started from a shell inherits. */
  readonly prefix: string | undefined;
  /** The running app bundle's quarantine attribute, '' without one. */
  readonly quarantine: () => string;
}

/** The `.app` folder this process runs from: the executable is in its Contents/MacOS. */
function appBundle(): string {
  return path.resolve(process.execPath, '../../..');
}

function quarantineOf(file: string): string {
  try {
    return execFileSync(
      '/usr/bin/xattr',
      ['-p', 'com.apple.quarantine', file],
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch {
    return '';
  }
}

/**
 * Homebrew moves a cask's app to the Applications folder, so the app's own path says
 * nothing. Two traces remain: a Caskroom folder per installed cask under Homebrew's prefix,
 * and Homebrew's name in the app's quarantine attribute, which needs no prefix. An install
 * under a custom prefix that also skipped quarantine (`--no-quarantine`, or a removed
 * attribute) is missed, and that app then updates itself ahead of `brew upgrade`.
 */
export function installedByHomebrew(
  channel: ReleaseChannel,
  traces: Partial<HomebrewTraces> = {},
): boolean {
  const {
    exists = fs.existsSync,
    prefix = process.env['HOMEBREW_PREFIX'],
    quarantine = () => quarantineOf(appBundle()),
  } = traces;
  return (
    [...HOMEBREW_PREFIXES, ...(prefix ? [prefix] : [])].some((folder) =>
      exists(path.join(folder, 'Caskroom', CASK_TOKEN[channel])),
    ) || quarantine().includes(HOMEBREW_QUARANTINE_AGENT)
  );
}

/** Only `-next` builds read prereleases; electron-updater then matches the `next` tag part. */
export function allowsPrerelease(channel: ReleaseChannel): boolean {
  return channel === 'next';
}

/** Trinity and Trinity Next are separate apps: an update must be a version of the same one. */
export function onChannel(channel: ReleaseChannel, version: string): boolean {
  try {
    return releaseChannel(version) === channel;
  } catch {
    return false;
  }
}

/**
 * Whether this process runs from inside a mounted AppImage. APPIMAGE alone is not proof: a
 * .deb install started from another app's AppImage inherits that variable.
 */
export function runsFromAppImage(
  env: NodeJS.ProcessEnv,
  execPath: string,
): boolean {
  return (
    !!env['APPIMAGE'] &&
    !!env['APPDIR'] &&
    execPath.startsWith(`${env['APPDIR']}/`)
  );
}

function writable(folder: string): boolean {
  try {
    fs.accessSync(folder, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** See `Install.replaceable`. */
function replaceable(appImage: boolean): boolean {
  if (process.platform === 'darwin') return app.isInApplicationsFolder();
  if (process.platform === 'linux') {
    return appImage && writable(path.dirname(process.env['APPIMAGE'] ?? ''));
  }
  return true;
}

let install: Install | undefined;
let updater: AppUpdater | undefined;
let readyVersion: string | null = null;
/** Held so the click handler outlives the function that showed it. */
let readyNotification: Notification | undefined;
/**
 * macOS: the version handed to the system updater, which has not accepted it yet.
 * `manual` when the Help menu asked for it, so the outcome is answered in a dialog.
 */
let awaitingSystemUpdater: {
  version: string;
  manual: boolean;
  since: number;
} | null = null;
/** The version a running check is downloading. */
let downloadingVersion: string | null = null;
/** Linux: the downloaded AppImage, which an install moves over the running one. */
let downloadedFiles: readonly string[] = [];
/** Set once electron-updater says the install has begun. */
let installStarted = false;
let checking: Promise<void> | undefined;
let menuCheck: Promise<void> | undefined;
let restartOffer: Promise<void> | undefined;
let manualNotice: Promise<void> | undefined;

function thisInstall(): Install {
  if (install) return install;
  const appImage = runsFromAppImage(process.env, process.execPath);
  const rest = {
    platform: process.platform,
    checksEnabled: updateChecksEnabled(),
    appImage,
    replaceable: replaceable(appImage),
  };
  install = {
    ...rest,
    // Asked last: it can start a process, and only decides for an app that would update.
    homebrewCask:
      process.platform === 'darwin' &&
      selfUpdates({ ...rest, homebrewCask: false }) &&
      installedByHomebrew(appChannel()),
  };
  return install;
}

function prefsPath(): string {
  return path.join(app.getPath('userData'), PREFS_FILE);
}

/** The "Download updates automatically" setting; on unless the user switched it off. */
export function downloadsAutomatically(): boolean {
  try {
    const prefs: unknown = JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
    return !(
      typeof prefs === 'object' &&
      prefs !== null &&
      'downloadAutomatically' in prefs &&
      prefs.downloadAutomatically === false
    );
  } catch {
    return true;
  }
}

/** Whether a downloaded update waits for a restart; the Help menu shows its item then. */
export function updateReady(): boolean {
  return readyVersion !== null;
}

/**
 * False when the downloaded file is gone. Installing would then delete the running AppImage
 * and put nothing in its place: electron-updater unlinks the old file before it moves the
 * new one. The download cache is cleared when its content is not the expected update.
 */
function downloadIntact(): boolean {
  return downloadedFiles.every((file) => fs.existsSync(file));
}

function forgetUpdate(): void {
  readyVersion = null;
  readyNotification = undefined;
  const item = restartMenuItem();
  if (item) item.visible = false;
}

function restartMenuItem(): Electron.MenuItem | null | undefined {
  return Menu.getApplicationMenu()?.getMenuItemById(RESTART_TO_UPDATE_MENU_ID);
}

export function restartToUpdate(): void {
  if (!updateReady()) return;
  if (!downloadIntact()) {
    // The next check downloads it again.
    forgetUpdate();
    return;
  }
  updater?.quitAndInstall();
  // electron-updater only logs an AppImage it could not put in place. It would have
  // announced the install in an earlier setImmediate than this one.
  if (process.platform === 'linux') {
    setImmediate(() => {
      if (!installStarted) void checkForUpdates({ manual: false });
    });
  }
}

function announceReady(version: string, manual: boolean): void {
  if (readyVersion === version) return;
  readyVersion = version;
  const item = restartMenuItem();
  if (item) item.visible = true;
  if (manual) {
    // A notification can be switched off or suppressed by the OS; a menu click must answer.
    void offerRestart(version);
    return;
  }
  if (!Notification.isSupported()) return;
  readyNotification = new Notification({
    title: t('update.ready', { app: appIdentity().productName, version }),
    body: t('update.restartHint'),
  }).on('click', restartToUpdate);
  readyNotification.show();
}

/** One dialog at a time, however often it is asked for. */
function offerRestart(version: string): Promise<void> {
  restartOffer ??= showMessage({
    type: 'info',
    message: t('update.ready', { app: appIdentity().productName, version }),
    buttons: [t('menu.restartToUpdate'), t('update.later')],
    defaultId: 0,
    cancelId: 1,
  })
    .then(({ response }) => {
      if (response !== 0) return;
      restartToUpdate();
      // The download had vanished, so the restart only forgot it: check again instead.
      if (!updateReady()) void check(true);
    })
    .finally(() => (restartOffer = undefined));
  return restartOffer;
}

function configureUpdater(): AppUpdater {
  const channel = appChannel();
  // On Linux `autoUpdater` picks the .deb updater when the package carries a package-type
  // file. Only an AppImage reaches this point, so name its updater.
  const configured =
    process.platform === 'linux' ? new AppImageUpdater() : autoUpdater;
  configured.autoDownload = true;
  configured.autoInstallOnAppQuit = downloadsAutomatically();
  // Replaces the random per-install id electron-updater would send with each check.
  configured.requestHeaders = { 'x-user-staging-id': '0' };
  configured.allowPrerelease = allowsPrerelease(channel);
  configured.allowDowngrade = false;
  // The channel is checked again here, whatever GitHub marks as latest or prerelease.
  const supported = configured.isUpdateSupported;
  configured.isUpdateSupported = async (info) =>
    onChannel(channel, info.version) && (await supported(info));
  // An install that really starts closes the windows before `before-quit`, and an unarmed
  // close handler would hide the window to the tray instead. A failed one never gets here.
  electronAutoUpdater.on('before-quit-for-update', () => {
    installStarted = true;
    setQuitting();
    // The new AppImage is already starting and exits if this process still holds the lock.
    if (process.platform === 'linux') app.releaseSingleInstanceLock();
  });
  // electron-updater installs a downloaded AppImage on `quit`, which comes after this.
  app.on('before-quit', () => {
    if (!downloadIntact()) configured.autoInstallOnAppQuit = false;
  });
  if (process.platform === 'darwin') {
    // Electron's own updater says when macOS has checked and unpacked the update, and
    // when it refused it.
    electronAutoUpdater.on('update-downloaded', () => {
      const accepted = awaitingSystemUpdater;
      awaitingSystemUpdater = null;
      if (accepted) announceReady(accepted.version, accepted.manual);
    });
    const refused = (): void => {
      const pending = awaitingSystemUpdater;
      awaitingSystemUpdater = null;
      if (pending) void announceFromNotice(pending.manual);
    };
    electronAutoUpdater.on('error', refused);
    // It was offered an update, so finding none is a refusal too.
    electronAutoUpdater.on('update-not-available', refused);
  }
  return configured;
}

/** Whether macOS is checking a bundle, and not for longer than it ever needs. */
function handOffPending(): boolean {
  return (
    !!awaitingSystemUpdater &&
    Date.now() - awaitingSystemUpdater.since < HAND_OFF_PATIENCE_MS
  );
}

/** The notice's check. A manual one ends in a dialog, so it is neither awaited nor stacked. */
function announceFromNotice(manual: boolean): Promise<void> {
  if (!manual) return checkForUpdates({ manual: false });
  manualNotice ??= checkForUpdates({ manual: true }).finally(
    () => (manualNotice = undefined),
  );
  return Promise.resolve();
}

/** The download can take minutes, and until it ends nothing else would answer a click. */
function showDownloading(version: string): void {
  void showMessage({
    type: 'info',
    message: t('update.available', { app: appIdentity().productName, version }),
    detail: t('update.downloading'),
  });
}

/**
 * Check and download with electron-updater; resolves once the outcome is known. A `manual`
 * check, from the Help menu, says what it found in a dialog.
 */
async function downloadUpdate(
  from: AppUpdater,
  manual: boolean,
): Promise<void> {
  const result = await from.checkForUpdates();
  if (!result?.downloadPromise) {
    if (manual) showUpToDate();
    return;
  }
  const { version } = result.updateInfo;
  // Also for a click that is waiting for this background check to finish.
  if (manual || menuCheck) showDownloading(version);
  downloadingVersion = version;
  const files = await result.downloadPromise.finally(
    () => (downloadingVersion = null),
  );
  if (process.platform === 'darwin') {
    // The promise only says the system updater can fetch the file.
    awaitingSystemUpdater = { version, manual, since: Date.now() };
    // With install-on-quit off electron-updater stops there, and nothing would ever be
    // ready. Its own quitAndInstall asks the system updater the same way.
    if (!from.autoInstallOnAppQuit) electronAutoUpdater.checkForUpdates();
    return;
  }
  downloadedFiles = files;
  from.autoInstallOnAppQuit = downloadsAutomatically();
  announceReady(version, manual);
}

function updaterTimeout(): Promise<never> {
  return new Promise((_resolve, reject) =>
    setTimeout(
      () => reject(new Error('the updater did not answer')),
      UPDATER_TIMEOUT_MS,
    ).unref(),
  );
}

async function downloadOrAnnounce(manual: boolean): Promise<void> {
  // macOS already checks a bundle: another run would only disturb it.
  if (updateReady() || handOffPending()) return;
  // A check from the Help menu downloads the update it finds, whatever the setting says.
  if (updater && (manual || downloadsAutomatically())) {
    try {
      await Promise.race([downloadUpdate(updater, manual), updaterTimeout()]);
      return;
    } catch (error) {
      // The first line only: a feed error carries the whole feed.
      console.warn(
        '[auto-update] using the update notice:',
        String(error).split('\n', 1)[0],
      );
    }
  }
  await announceFromNotice(manual);
}

/** One check at a time. Only a `manual` one opens dialogs or downloads with the setting off. */
function check(manual = false): Promise<void> {
  checking ??= downloadOrAnnounce(manual).finally(() => (checking = undefined));
  return checking;
}

async function answerMenuCheck(): Promise<void> {
  if (downloadingVersion) showDownloading(downloadingVersion);
  // A running check finishes first, and may already bring the update.
  await checking;
  if (readyVersion !== null) {
    void offerRestart(readyVersion);
  } else if (awaitingSystemUpdater && handOffPending()) {
    // Already with the system updater: its answer now goes to this click.
    if (!awaitingSystemUpdater.manual) {
      showDownloading(awaitingSystemUpdater.version);
    }
    awaitingSystemUpdater.manual = true;
  } else {
    await check(true);
  }
}

/**
 * Help → Check for Updates…. An install that updates itself checks with its updater,
 * downloads what it finds and offers the restart; every outcome is answered in a dialog.
 * Any other install keeps the notice's own check.
 */
export function checkForUpdatesFromMenu(): Promise<void> {
  if (!updater) return checkForUpdates({ manual: true });
  menuCheck ??= answerMenuCheck().finally(() => (menuCheck = undefined));
  return menuCheck;
}

function trusted(event: IpcMainInvokeEvent): boolean {
  const win = getMainWindow();
  return !!win && event.sender === win.webContents;
}

/** The settings switch. `available` is false on installs that never update themselves. */
function registerAutoUpdateIpc(): void {
  ipcMain.handle(GET_AUTO_UPDATE_CHANNEL, (event) =>
    trusted(event)
      ? {
          available: selfUpdates(thisInstall()),
          enabled: downloadsAutomatically(),
        }
      : { available: false, enabled: false },
  );
  ipcMain.handle(SET_AUTO_UPDATE_CHANNEL, (event, raw: unknown) => {
    if (!trusted(event)) {
      return { kind: 'rejected', diagnostic: { code: 'sender-rejected' } };
    }
    if (typeof raw !== 'boolean') {
      return { kind: 'rejected', diagnostic: { code: 'invalid-auto-update' } };
    }
    try {
      fs.writeFileSync(
        prefsPath(),
        JSON.stringify({ downloadAutomatically: raw }),
      );
    } catch {
      return {
        kind: 'rejected',
        diagnostic: { code: 'auto-update-prefs-write-failed' },
      };
    }
    // Off also keeps an AppImage's downloaded update from installing on quit. On macOS the
    // system updater already holds a downloaded update and installs it regardless.
    if (updater) updater.autoInstallOnAppQuit = raw;
    if (raw && updater) void check();
    return { kind: 'completed' };
  });
}

/** Start update handling: self-update where the install supports it, the notice elsewhere. */
export function startAutoUpdate(): void {
  registerAutoUpdateIpc();
  if (selfUpdates(thisInstall())) updater = configureUpdater();
  startUpdateChecks(() => check());
}
