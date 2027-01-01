import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Electron's app as far as the data folder needs it, with the calls in order. */
const electron = vi.hoisted(() => ({
  appData: '',
  userData: '',
  isPackaged: true,
  version: '0.10.0',
  userDataDirSwitch: '',
  lockHeld: false,
  calls: [] as string[],
  quitHandlers: [] as (() => void)[],
  /** Runs when the lock is asked for; false means another copy has it. */
  onLockRequest: (): boolean => true,
}));

vi.mock('electron', () => ({
  dialog: {},
  app: {
    get isPackaged() {
      return electron.isPackaged;
    },
    getVersion: () => electron.version,
    getPath: (name: 'appData' | 'userData') => electron[name],
    setPath: (_name: 'userData', path: string) => {
      if (!isAbsolute(path)) throw new Error('Path must be absolute');
      electron.userData = path;
    },
    once: (_event: 'quit', handler: () => void) => {
      electron.quitHandlers.push(handler);
    },
    hasSingleInstanceLock: () => electron.lockHeld,
    commandLine: { getSwitchValue: () => electron.userDataDirSwitch },
    requestSingleInstanceLock: () => {
      if (electron.lockHeld) return true;
      electron.calls.push('lock');
      electron.lockHeld = electron.onLockRequest();
      return electron.lockHeld;
    },
    releaseSingleInstanceLock: () => {
      electron.calls.push('release');
      electron.lockHeld = false;
    },
  },
}));

/** Real file calls, with a hook just before the rename and folders that refuse to be read. */
const beforeRename = vi.hoisted(() => ({ run: (): void => undefined }));
const unreadable = vi.hoisted(() => new Set<string>());
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: (path: string) =>
      !unreadable.has(dirname(path)) && actual.existsSync(path),
    readdirSync: (path: string) => {
      if (unreadable.has(path)) {
        throw Object.assign(new Error('no access'), { code: 'EACCES' });
      }
      return actual.readdirSync(path);
    },
    renameSync: (from: string, to: string) => {
      electron.calls.push('rename');
      beforeRename.run();
      actual.renameSync(from, to);
    },
  };
});

const hostPlatform = process.platform;

function runOn(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform });
}

function folder(name: string): string {
  return join(electron.appData, name);
}

/** A data folder as an app that has run leaves it; `account` tells two folders apart. */
function writeData(name: string, account: string): void {
  fs.mkdirSync(join(folder(name), 'IndexedDB'), { recursive: true });
  fs.writeFileSync(join(folder(name), 'IndexedDB', 'account'), account);
}

function accountIn(name: string): string {
  return fs.readFileSync(join(folder(name), 'IndexedDB', 'account'), 'utf8');
}

/** The links Electron's lock consists of on Linux and macOS, as process `pid` leaves them. */
function writeLockLinks(name: string, pid: number): void {
  fs.symlinkSync(`devbox-${pid}`, join(folder(name), 'SingletonLock'));
  fs.symlinkSync('1234', join(folder(name), 'SingletonCookie'));
  fs.symlinkSync('/tmp/gone/socket', join(folder(name), 'SingletonSocket'));
}

function quit(): void {
  electron.quitHandlers.forEach((handler) => handler());
}

/** app-identity caches the channel for the process, so each run loads fresh copies. */
async function prepare(): Promise<boolean> {
  vi.resetModules();
  const { prepareDataFolder } = await import('./data-folder');
  return prepareDataFolder();
}

describe('data folder', () => {
  beforeEach(() => {
    electron.appData = fs.mkdtempSync(join(tmpdir(), 'trinity-data-folder-'));
    electron.userData = folder('Trinity');
    electron.isPackaged = true;
    electron.version = '0.10.0';
    electron.userDataDirSwitch = '';
    electron.lockHeld = false;
    electron.calls = [];
    electron.quitHandlers = [];
    electron.onLockRequest = () => true;
    beforeRename.run = () => undefined;
    unreadable.clear();
    runOn('linux');
    vi.stubEnv('TRINITY_E2E_MOVE_DATA', undefined);
    vi.stubEnv('APPIMAGE_SILENT_INSTALL', undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    runOn(hostPlatform);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(electron.appData, { recursive: true, force: true });
  });

  it('starts fresh in the new folder', async () => {
    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(electron.calls).toEqual([]);
    expect(fs.readdirSync(electron.appData)).toEqual([]);
  });

  it.each(['Local Storage', 'IndexedDB', 'trinity-secure-store.json'])(
    'moves the old folder once, when it holds %s',
    async (entry) => {
      fs.mkdirSync(join(folder('Trinity'), entry), { recursive: true });

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(fs.readdirSync(electron.appData)).toEqual(['Trinity Chat']);
      expect(fs.readdirSync(folder('Trinity Chat'))).toEqual([entry]);

      electron.lockHeld = false;
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(electron.calls.filter((call) => call === 'rename')).toHaveLength(
        1,
      );
    },
  );

  it('leaves both alone when both have data', async () => {
    writeData('Trinity', 'old');
    writeData('Trinity Chat', 'new');

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(accountIn('Trinity')).toBe('old');
    expect(accountIn('Trinity Chat')).toBe('new');
    expect(electron.calls).toEqual([]);
  });

  it('ignores an empty old folder', async () => {
    fs.mkdirSync(folder('Trinity'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(electron.calls).toEqual([]);
  });

  it.each(['linux', 'win32'] as const)(
    'moves over an empty new folder on %s',
    async (platform) => {
      runOn(platform);
      writeData('Trinity', 'old');
      fs.mkdirSync(folder('Trinity Chat'));

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(accountIn('Trinity Chat')).toBe('old');
      expect(fs.existsSync(folder('Trinity'))).toBe(false);
    },
  );

  it('stays on the old folder when the new one holds files but no account data', async () => {
    writeData('Trinity', 'old');
    fs.mkdirSync(folder('Trinity Chat'));
    fs.writeFileSync(join(folder('Trinity Chat'), 'notes.txt'), 'not ours');

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(accountIn('Trinity')).toBe('old');
    expect(fs.readdirSync(folder('Trinity Chat'))).toEqual(['notes.txt']);
  });

  it('stays on the old folder when the new name is a link', async () => {
    writeData('Trinity', 'old');
    fs.mkdirSync(folder('elsewhere'));
    fs.symlinkSync(folder('elsewhere'), folder('Trinity Chat'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(accountIn('Trinity')).toBe('old');
    expect(fs.lstatSync(folder('Trinity Chat')).isSymbolicLink()).toBe(true);
  });

  it('stays on the old folder and moves nothing when its link leads nowhere', async () => {
    fs.symlinkSync(folder('unmounted'), folder('Trinity'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(electron.calls).toEqual([]);
    expect(fs.readdirSync(electron.appData)).toEqual(['Trinity']);
  });

  it('stays on the old folder and moves nothing when it cannot be read', async () => {
    writeData('Trinity', 'old');
    unreadable.add(folder('Trinity'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(electron.calls).toEqual([]);
    expect(fs.readdirSync(electron.appData)).toEqual(['Trinity']);
  });

  it('stays on the new folder when it cannot be read, and leaves the old one alone', async () => {
    writeData('Trinity', 'old');
    writeData('Trinity Chat', 'new');
    unreadable.add(folder('Trinity Chat'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(electron.calls).toEqual([]);
    expect(accountIn('Trinity')).toBe('old');
  });

  it('stays on the new folder when its link leads nowhere, and leaves the old one alone', async () => {
    writeData('Trinity', 'old');
    fs.symlinkSync(folder('unmounted'), folder('Trinity Chat'));

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(electron.calls).toEqual([]);
    expect(accountIn('Trinity')).toBe('old');
  });

  it('stays on the old folder when a file has the new name', async () => {
    writeData('Trinity', 'old');
    fs.writeFileSync(folder('Trinity Chat'), 'not a folder');

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(fs.readFileSync(folder('Trinity Chat'), 'utf8')).toBe(
      'not a folder',
    );
  });

  it('works with a relative application-data folder', async () => {
    writeData('Trinity', 'old');
    const absolute = folder('Trinity Chat');
    electron.appData = relative(process.cwd(), electron.appData);

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(absolute);
    expect(accountIn('Trinity Chat')).toBe('old');
  });

  it('quits when an older copy is running, and moves nothing', async () => {
    writeData('Trinity', 'old');
    electron.onLockRequest = () => false;

    expect(await prepare()).toBe(false);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(electron.calls).toEqual(['lock']);
    expect(accountIn('Trinity')).toBe('old');
  });

  it.each(['linux', 'darwin'] as const)(
    'keeps the lock during the move on %s, because it moves along',
    async (platform) => {
      runOn(platform);
      writeData('Trinity', 'old');

      expect(await prepare()).toBe(true);
      expect(electron.calls).toEqual(['lock', 'rename']);
      expect(electron.lockHeld).toBe(true);
    },
  );

  it('removes the lock that moved along when the app quits', async () => {
    writeData('Trinity', 'old');
    writeLockLinks('Trinity', process.pid);

    await prepare();
    expect(fs.readdirSync(folder('Trinity Chat'))).toContain('SingletonLock');
    quit();
    expect(fs.readdirSync(folder('Trinity Chat'))).toEqual(['IndexedDB']);
  });

  it('leaves the lock alone at quit once this app has given it up', async () => {
    writeData('Trinity', 'old');
    writeLockLinks('Trinity', process.pid);

    await prepare();
    electron.lockHeld = false;
    quit();
    expect(fs.readdirSync(folder('Trinity Chat'))).toHaveLength(4);
  });

  it('leaves the lock alone at quit when it names another process', async () => {
    writeData('Trinity', 'old');
    writeLockLinks('Trinity', process.pid + 1);

    await prepare();
    quit();
    expect(fs.readdirSync(folder('Trinity Chat'))).toHaveLength(4);
  });

  it('leaves the lock to Electron when this start moved nothing', async () => {
    writeData('Trinity Chat', 'new');

    await prepare();
    expect(electron.quitHandlers).toEqual([]);
  });

  it('releases the lock before the move on Windows, where its file blocks the rename', async () => {
    runOn('win32');
    writeData('Trinity', 'old');

    expect(await prepare()).toBe(true);
    expect(electron.calls).toEqual(['lock', 'release', 'rename']);
    expect(electron.userData).toBe(folder('Trinity Chat'));
  });

  it('uses the folder another start has just moved', async () => {
    writeData('Trinity', 'old');
    electron.onLockRequest = () => {
      fs.renameSync(folder('Trinity'), folder('Trinity Chat'));
      electron.calls = [];
      return true;
    };

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder('Trinity Chat'));
    expect(electron.calls).toEqual(['release']);
    expect(electron.lockHeld).toBe(false);
    expect(accountIn('Trinity Chat')).toBe('old');
  });

  it.each(['linux', 'win32'] as const)(
    'uses the new folder when another start moves it first and the rename fails on %s',
    async (platform) => {
      runOn(platform);
      writeData('Trinity', 'old');
      beforeRename.run = () => {
        fs.cpSync(folder('Trinity'), folder('Trinity Chat'), {
          recursive: true,
        });
        fs.rmSync(folder('Trinity'), { recursive: true });
      };

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(electron.lockHeld).toBe(false);
      expect(accountIn('Trinity Chat')).toBe('old');
    },
  );

  it('quits when the rename fails on Windows because another copy took the lock', async () => {
    runOn('win32');
    writeData('Trinity', 'old');
    beforeRename.run = () => {
      electron.onLockRequest = () => false;
      throw Object.assign(new Error('locked'), { code: 'EPERM' });
    };

    expect(await prepare()).toBe(false);
    expect(electron.userData).toBe(folder('Trinity'));
    expect(electron.calls).toEqual(['lock', 'release', 'rename', 'lock']);
    expect(accountIn('Trinity')).toBe('old');
  });

  it.each(['linux', 'darwin', 'win32'] as const)(
    'stays on the old folder when the rename fails on %s, logs no path, and tries again next time',
    async (platform) => {
      runOn(platform);
      writeData('Trinity', 'old');
      beforeRename.run = () => {
        throw Object.assign(new Error(`EPERM: rename '${folder('Trinity')}'`), {
          code: 'EPERM',
        });
      };

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity'));
      expect(electron.lockHeld).toBe(true);
      expect(accountIn('Trinity')).toBe('old');
      expect(console.warn).toHaveBeenCalledOnce();
      const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
      expect(logged).toContain('EPERM');
      expect(logged).not.toContain(electron.appData);

      electron.lockHeld = false;
      beforeRename.run = () => undefined;
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(accountIn('Trinity Chat')).toBe('old');
    },
  );

  describe('when an older AppImage starts it to update', () => {
    beforeEach(() => vi.stubEnv('APPIMAGE_SILENT_INSTALL', 'true'));

    it('stays on the old folder, which the older app still writes, and moves it next time', async () => {
      writeData('Trinity', 'old');

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity'));
      expect(electron.calls).toEqual([]);
      expect(fs.readdirSync(electron.appData)).toEqual(['Trinity']);

      // The next start can be the app relaunching itself, which passes its environment on.
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
      expect(accountIn('Trinity Chat')).toBe('old');
    });

    it('uses a new folder that has data', async () => {
      writeData('Trinity', 'old');
      writeData('Trinity Chat', 'new');

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
    });

    it('starts in the new folder when there is no old data', async () => {
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder('Trinity Chat'));
    });
  });

  it('keeps --user-data-dir', async () => {
    writeData('Trinity', 'old');
    electron.userDataDirSwitch = '/tmp/own-profile';
    electron.userData = '/tmp/own-profile';

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe('/tmp/own-profile');
    expect(electron.calls).toEqual([]);
    expect(accountIn('Trinity')).toBe('old');
  });

  it.each([
    ['0.10.0', 'Trinity', 'Trinity Chat'],
    ['0.10.0-next.0', 'Trinity Next', 'Trinity Chat Next'],
  ])('moves only its own channel (%s)', async (version, old, next) => {
    electron.version = version;
    writeData('Trinity', 'Trinity');
    writeData('Trinity Next', 'Trinity Next');
    const other = old === 'Trinity' ? 'Trinity Next' : 'Trinity';

    expect(await prepare()).toBe(true);
    expect(electron.userData).toBe(folder(next));
    expect(fs.readdirSync(electron.appData).sort()).toEqual(
      [next, other].sort(),
    );
    expect(accountIn(next)).toBe(old);
    expect(accountIn(other)).toBe(other);
  });

  describe('in a development run', () => {
    let names: { internalName: string; productName: string };

    beforeEach(async () => {
      electron.isPackaged = false;
      vi.resetModules();
      names = (await import('./app-identity')).appIdentity();
    });

    it('never moves, and uses the old folder while only it has the data', async () => {
      writeData(names.internalName, 'released app');

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder(names.internalName));
      expect(electron.calls).toEqual([]);
      expect(accountIn(names.internalName)).toBe('released app');
    });

    it('uses the new folder once that has data, or when neither has', async () => {
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder(names.productName));

      writeData(names.internalName, 'old');
      writeData(names.productName, 'new');
      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder(names.productName));
      expect(electron.calls).toEqual([]);
    });

    it('moves only when the journey switch asks for it', async () => {
      writeData(names.internalName, 'journey');
      vi.stubEnv('TRINITY_E2E_MOVE_DATA', '1');

      expect(await prepare()).toBe(true);
      expect(electron.userData).toBe(folder(names.productName));
      expect(accountIn(names.productName)).toBe('journey');
    });
  });
});
