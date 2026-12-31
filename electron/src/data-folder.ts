import { app } from 'electron';
import { existsSync, renameSync, rmdirSync } from 'node:fs';
import * as path from 'node:path';
import { appIdentity } from './app-identity';

/** Any of these means a data folder holds somebody's accounts, keys or settings. */
const DATA_ENTRIES = [
  'Local Storage',
  'IndexedDB',
  'trinity-secure-store.json',
];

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
  const oldFolder = path.join(app.getPath('appData'), internalName);
  const newFolder = path.join(app.getPath('appData'), productName);

  if (hasData(newFolder) || !hasData(oldFolder)) {
    app.setPath('userData', newFolder);
    return true;
  }
  app.setPath('userData', oldFolder);
  // A development run must not take the installed app's data away from it.
  if (!app.isPackaged && process.env['TRINITY_E2E_MOVE_DATA'] !== '1') {
    return true;
  }
  return moveDataFolder(oldFolder, newFolder);
}

function hasData(folder: string): boolean {
  return DATA_ENTRIES.some((entry) => existsSync(path.join(folder, entry)));
}

function moveDataFolder(oldFolder: string, newFolder: string): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  if (hasData(newFolder)) {
    useFolderMovedByAnotherStart(newFolder);
    return true;
  }
  // Linux and macOS: keep the lock. It moves along with the folder and stays valid. Released
  // before the rename, a second start could open an empty app or, after 20 s, kill this one.
  // Windows refuses to rename a folder while the lock file in it is open.
  if (process.platform === 'win32') app.releaseSingleInstanceLock();
  if (renameFolder(oldFolder, newFolder)) {
    app.setPath('userData', newFolder);
    return true;
  }
  if (!app.requestSingleInstanceLock()) return false;
  if (hasData(newFolder)) useFolderMovedByAnotherStart(newFolder);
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
