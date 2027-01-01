import { app } from 'electron';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import * as path from 'node:path';
import { appIdentity } from './app-identity';

/** Any of these means a data folder holds somebody's accounts, keys or settings. */
const DATA_ENTRIES = [
  'Local Storage',
  'IndexedDB',
  'trinity-secure-store.json',
];

/** What Electron's single-instance lock consists of on Linux and macOS. */
const LOCK_LINKS = ['SingletonSocket', 'SingletonCookie', 'SingletonLock'];

/**
 * Pick this run's data folder, and move the data once from the folder named after the internal
 * name to the one named after the product name. Returns false when another copy is running on
 * the old folder: it has been told to come forward, and this one must quit. Call before
 * anything reads `userData`; a single-instance lock taken here stays held.
 */
export function prepareDataFolder(): boolean {
  // Chromium ignores the switch without a value, so an empty one counts as not given.
  if (app.commandLine.getSwitchValue('user-data-dir') !== '') return true;

  const { internalName, productName } = appIdentity();
  // Absolute, because setPath refuses the relative path a relative XDG_CONFIG_HOME gives.
  const appData = path.resolve(app.getPath('appData'));
  const oldFolder = path.join(appData, internalName);
  const newFolder = path.join(appData, productName);

  // An unreadable folder may hold the data, so it is used rather than replaced by another one.
  // The single-instance lock can't be taken in it, so the app quits, as it always has.
  if (contentOf(newFolder) !== 'no data') {
    app.setPath('userData', newFolder);
    return true;
  }
  const oldContent = contentOf(oldFolder);
  if (oldContent === 'no data') {
    app.setPath('userData', newFolder);
    return true;
  }
  app.setPath('userData', oldFolder);
  if (oldContent === 'unreadable' || !mayMoveData()) return true;
  if (isStartedByUpdate()) return true;
  return moveDataFolder(oldFolder, newFolder);
}

function contentOf(folder: string): 'data' | 'no data' | 'unreadable' {
  try {
    const entries = readdirSync(folder);
    return DATA_ENTRIES.some((entry) => entries.includes(entry))
      ? 'data'
      : 'no data';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return 'no data';
    return isMissing(folder) ? 'no data' : 'unreadable';
  }
}

/** False for a link whose target is gone, such as one to a disk that isn't mounted yet. */
function isMissing(folder: string): boolean {
  try {
    return lstatSync(folder, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

/** A development run must not take the installed app's data away from it. */
function mayMoveData(): boolean {
  return app.isPackaged || process.env['TRINITY_E2E_MOVE_DATA'] === '1';
}

/**
 * An older AppImage that updates itself starts this one, gives up its lock and only then quits, so
 * it may still be writing to the old folder. electron-updater marks that start. The mark is
 * removed, because the app passes its environment on when it relaunches itself.
 */
function isStartedByUpdate(): boolean {
  const isMarked = process.env['APPIMAGE_SILENT_INSTALL'] === 'true';
  delete process.env['APPIMAGE_SILENT_INSTALL'];
  return isMarked;
}

function moveDataFolder(oldFolder: string, newFolder: string): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  if (contentOf(newFolder) !== 'no data') {
    useFolderMovedByAnotherStart(newFolder);
    return true;
  }
  // Linux and macOS: keep the lock. It moves along with the folder and stays valid. Released
  // before the rename, a second start could open an empty app or, after 20 s, kill this one.
  // Windows refuses to rename a folder while the lock file in it is open.
  const lockMovesAlong = process.platform !== 'win32';
  if (!lockMovesAlong) app.releaseSingleInstanceLock();
  if (renameFolder(oldFolder, newFolder)) {
    app.setPath('userData', newFolder);
    if (lockMovesAlong) removeMovedLockOnQuit(newFolder);
    return true;
  }
  if (!app.requestSingleInstanceLock()) return false;
  if (contentOf(newFolder) !== 'no data') {
    useFolderMovedByAnotherStart(newFolder);
  }
  return true;
}

/** The lock held here belongs to the old folder; main takes the new folder's. */
function useFolderMovedByAnotherStart(newFolder: string): void {
  app.releaseSingleInstanceLock();
  app.setPath('userData', newFolder);
}

function renameFolder(oldFolder: string, newFolder: string): boolean {
  try {
    // Windows can't rename onto an existing folder. This refuses one that isn't empty.
    if (existsSync(newFolder)) rmdirSync(newFolder);
    renameSync(oldFolder, newFolder);
    return true;
  } catch (error) {
    // The message names the folders, so only the code is logged.
    console.warn(
      '[data-folder] could not move the data; staying on the old folder',
      (error as NodeJS.ErrnoException).code,
    );
    return false;
  }
}

/**
 * Electron removes its lock where it was taken, in the old folder. Left in the new one, it names
 * a process number that another program can get later, and a start could then hang and kill that
 * program if it is called `chrome`.
 */
function removeMovedLockOnQuit(newFolder: string): void {
  app.once('quit', () => {
    if (!app.hasSingleInstanceLock() || !isOwnLock(newFolder)) return;
    for (const link of LOCK_LINKS) {
      rmSync(path.join(newFolder, link), { force: true });
    }
  });
}

/** The lock is a link to `<host name>-<process number>`. */
function isOwnLock(folder: string): boolean {
  try {
    const owner = readlinkSync(path.join(folder, 'SingletonLock'));
    return owner.endsWith(`-${process.pid}`);
  } catch {
    return false;
  }
}
