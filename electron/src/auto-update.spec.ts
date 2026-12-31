import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Install } from './auto-update';
import type { ReleaseChannel } from './release-channel';

type Listener = (...args: never[]) => unknown;

const mocks = vi.hoisted(() => {
  const mainContents = { id: 'main' };
  return {
    mainContents,
    channel: { current: 'stable' as 'stable' | 'next' },
    files: new Map<string, string>(),
    handlers: new Map<string, Listener>(),
    electronListeners: new Map<string, Listener>(),
    appListeners: new Map<string, Listener>(),
    releaseLock: vi.fn(),
    inApplications: { current: true },
    readOnlyFolders: new Set<string>(),
    notifications: [] as Array<{
      options: { title: string; body: string };
      click?: () => void;
    }>,
    menuItem: { visible: false },
    quarantine: { current: '' },
    dialogs: [] as Array<{
      message: string;
      detail?: string;
      parented: boolean;
    }>,
    windowVisible: { current: true },
    xattrReads: { count: 0 },
    nativeCheck: vi.fn(),
    dialogResponse: { current: 1 },
    upToDate: vi.fn(),
    appImageUpdaters: { count: 0 },
    checksEnabled: { current: true },
    scheduled: { check: undefined as (() => Promise<void>) | undefined },
    notice: vi.fn(() => Promise.resolve()),
    setQuitting: vi.fn(),
    defaultSupported: vi.fn((_info: { version: string }) => true),
    autoUpdater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      allowPrerelease: undefined as boolean | undefined,
      allowDowngrade: true,
      isUpdateSupported: undefined as unknown as (info: {
        version: string;
      }) => boolean | Promise<boolean>,
      requestHeaders: undefined as Record<string, string> | undefined,
      checkForUpdates: vi.fn(),
      quitAndInstall: vi.fn(),
    },
  };
});

vi.mock('electron', () => ({
  app: {
    getPath: () => '/data',
    getLocale: () => 'en-US',
    isInApplicationsFolder: () => mocks.inApplications.current,
    on: (event: string, listener: Listener) =>
      mocks.appListeners.set(event, listener),
    releaseSingleInstanceLock: mocks.releaseLock,
  },
  // Electron's own updater, which announces an install that really starts.
  autoUpdater: {
    checkForUpdates: mocks.nativeCheck,
    on: (event: string, listener: Listener) =>
      mocks.electronListeners.set(event, listener),
  },
  dialog: {
    showMessageBox: (...args: unknown[]) => {
      const options = args.at(-1) as { message: string; detail?: string };
      mocks.dialogs.push({ ...options, parented: args.length === 2 });
      return Promise.resolve({ response: mocks.dialogResponse.current });
    },
  },
  ipcMain: {
    handle: (channel: string, handler: Listener) =>
      mocks.handlers.set(channel, handler),
  },
  Menu: {
    getApplicationMenu: () => ({ getMenuItemById: () => mocks.menuItem }),
  },
  Notification: class {
    static isSupported = () => true;
    private readonly entry: (typeof mocks.notifications)[number];
    constructor(options: { title: string; body: string }) {
      this.entry = { options };
      mocks.notifications.push(this.entry);
    }
    on(_event: string, handler: () => void) {
      this.entry.click = handler;
      return this;
    }
    show() {
      return undefined;
    }
  },
}));
vi.mock('electron-updater', () => ({
  autoUpdater: mocks.autoUpdater,
  // The module's own `autoUpdater` could pick the .deb updater on Linux.
  AppImageUpdater: function AppImageUpdater() {
    mocks.appImageUpdaters.count += 1;
    return mocks.autoUpdater;
  },
}));
vi.mock('node:child_process', () => ({
  execFileSync: () => {
    mocks.xattrReads.count += 1;
    if (!mocks.quarantine.current) throw new Error('No such xattr');
    return mocks.quarantine.current;
  },
}));
vi.mock('node:fs', () => ({
  constants: { W_OK: 2 },
  accessSync: (folder: string) => {
    if (mocks.readOnlyFolders.has(folder)) throw new Error('EACCES');
  },
  existsSync: (file: string) => mocks.files.has(file),
  readFileSync: (file: string) => {
    if (!mocks.files.has(file)) throw new Error('ENOENT');
    return mocks.files.get(file);
  },
  writeFileSync: (file: string, data: string) => {
    mocks.files.set(file, data);
  },
}));
vi.mock('./app-identity', () => ({
  appChannel: () => mocks.channel.current,
  appIdentity: () => ({
    productName:
      mocks.channel.current === 'next' ? 'Trinity Chat Next' : 'Trinity Chat',
  }),
}));
vi.mock('./update-check', () => ({
  checkForUpdates: mocks.notice,
  showUpToDate: mocks.upToDate,
  updateChecksEnabled: () => mocks.checksEnabled.current,
  startUpdateChecks: (check: () => Promise<void>) => {
    mocks.scheduled.check = check;
  },
}));
vi.mock('./window', () => ({
  getMainWindow: () => ({
    webContents: mocks.mainContents,
    isVisible: () => mocks.windowVisible.current,
  }),
  quitRequested: () => false,
  setQuitting: mocks.setQuitting,
}));

const PREFS = '/data/auto-update.json';
const GET = 'trinity:host:v1:auto-update:get';
const SET = 'trinity:host:v1:auto-update:set';

/** A fresh module, started as `channel` on `platform`; module state resets with it. */
async function start(
  platform: NodeJS.Platform,
  channel: ReleaseChannel = 'stable',
  env: Record<string, string> = {},
) {
  vi.resetModules();
  vi.stubGlobal('process', {
    ...process,
    platform,
    env,
    execPath: '/tmp/.mount_Trinity/trinity',
  });
  mocks.channel.current = channel;
  const module = await import('./auto-update');
  module.startAutoUpdate();
  const invoke = (
    ipc: string,
    payload?: unknown,
    sender = mocks.mainContents,
  ) =>
    (mocks.handlers.get(ipc) as (event: unknown, raw: unknown) => unknown)(
      { sender },
      payload,
    );
  return { module, invoke, check: () => mocks.scheduled.check?.() };
}

const appImage = {
  APPIMAGE: '/home/me/Trinity.AppImage',
  APPDIR: '/tmp/.mount_Trinity',
};

beforeEach(() => {
  vi.unstubAllGlobals();
  mocks.files.clear();
  mocks.handlers.clear();
  mocks.electronListeners.clear();
  mocks.appListeners.clear();
  mocks.releaseLock.mockClear();
  vi.useRealTimers();
  mocks.inApplications.current = true;
  mocks.readOnlyFolders.clear();
  mocks.notifications.length = 0;
  mocks.menuItem.visible = false;
  mocks.quarantine.current = '';
  mocks.dialogs.length = 0;
  mocks.windowVisible.current = true;
  mocks.xattrReads.count = 0;
  mocks.nativeCheck.mockClear();
  mocks.dialogResponse.current = 1;
  mocks.upToDate.mockClear();
  mocks.appImageUpdaters.count = 0;
  mocks.checksEnabled.current = true;
  mocks.scheduled.check = undefined;
  mocks.notice.mockClear();
  mocks.setQuitting.mockClear();
  mocks.defaultSupported.mockClear();
  Object.assign(mocks.autoUpdater, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: undefined,
    allowDowngrade: true,
    isUpdateSupported: mocks.defaultSupported,
    requestHeaders: undefined,
  });
  mocks.autoUpdater.checkForUpdates.mockReset();
  mocks.autoUpdater.checkForUpdates.mockResolvedValue(null);
  mocks.autoUpdater.quitAndInstall.mockReset();
});

describe('selfUpdates', () => {
  const install = (overrides: Partial<Install>): Install => ({
    platform: 'darwin',
    checksEnabled: true,
    appImage: false,
    homebrewCask: false,
    replaceable: true,
    ...overrides,
  });

  it.each<[string, Partial<Install>, boolean]>([
    ['the macOS app', { platform: 'darwin' }, true],
    ['a Homebrew cask', { platform: 'darwin', homebrewCask: true }, false],
    ['an AppImage', { platform: 'linux', appImage: true }, true],
    ['a .deb install', { platform: 'linux' }, false],
    // Run from the mounted .dmg, or an AppImage in a folder the user cannot write to.
    ['a macOS app outside Applications', { replaceable: false }, false],
    [
      'an AppImage in a read-only folder',
      { platform: 'linux', appImage: true, replaceable: false },
      false,
    ],
    ['Windows, unsigned', { platform: 'win32' }, false],
    ['an unpackaged run or a disabled check', { checksEnabled: false }, false],
    [
      'a disabled check in an AppImage',
      { platform: 'linux', appImage: true, checksEnabled: false },
      false,
    ],
  ])('%s', async (_name, overrides, expected) => {
    const { selfUpdates } = await import('./auto-update');
    expect(selfUpdates(install(overrides))).toBe(expected);
  });
});

describe('installedByHomebrew', () => {
  it.each<[ReleaseChannel, string, boolean]>([
    ['stable', '/opt/homebrew/Caskroom/trinity', true],
    ['stable', '/usr/local/Caskroom/trinity', true],
    ['next', '/opt/homebrew/Caskroom/trinity@next', true],
    ['stable', '/opt/homebrew/Caskroom/trinity-chat', true],
    ['next', '/opt/homebrew/Caskroom/trinity-chat@next', true],
    // The other channel's cask says nothing about this app.
    ['stable', '/opt/homebrew/Caskroom/trinity@next', false],
    ['next', '/opt/homebrew/Caskroom/trinity', false],
    ['stable', '/opt/homebrew/Caskroom/trinity-chat@next', false],
    ['next', '/opt/homebrew/Caskroom/trinity-chat', false],
  ])('%s with %s', async (channel, caskroom, expected) => {
    const { installedByHomebrew } = await import('./auto-update');
    expect(
      installedByHomebrew(channel, {
        exists: (file) => file === caskroom,
        prefix: undefined,
        quarantine: () => '',
      }),
    ).toBe(expected);
  });

  it('finds the cask under a custom prefix an app started from a shell inherits', async () => {
    const { installedByHomebrew } = await import('./auto-update');
    expect(
      installedByHomebrew('stable', {
        exists: (file) => file === '/Users/me/brew/Caskroom/trinity',
        prefix: '/Users/me/brew',
        quarantine: () => '',
      }),
    ).toBe(true);
  });

  it.each([
    ['Homebrew', '0181;65a1b2c3;Homebrew Cask;0A1B2C3D', true],
    ['a browser', '0083;65a1b2c3;Safari;0A1B2C3D', false],
    ['nothing', '', false],
  ])(
    'reads an app that %s quarantined, wherever Homebrew lives',
    async (_agent, quarantine, expected) => {
      const { installedByHomebrew } = await import('./auto-update');
      expect(
        installedByHomebrew('stable', {
          exists: () => false,
          prefix: undefined,
          quarantine: () => quarantine,
        }),
      ).toBe(expected);
    },
  );
});

describe('runsFromAppImage', () => {
  it.each<[string, Record<string, string>, string, boolean]>([
    ['an AppImage', appImage, '/tmp/.mount_Trinity/trinity', true],
    ['no AppImage variables', {}, '/opt/Trinity/trinity', false],
    // Started from another app's AppImage, whose variables it inherited.
    [
      'a .deb with inherited variables',
      appImage,
      '/opt/Trinity/trinity',
      false,
    ],
    [
      'APPIMAGE without a mount',
      { APPIMAGE: appImage.APPIMAGE },
      '/tmp/.mount_Trinity/trinity',
      false,
    ],
  ])('%s', async (_name, env, execPath, expected) => {
    const { runsFromAppImage } = await import('./appimage-menu-entry');
    expect(runsFromAppImage(env, execPath)).toBe(expected);
  });
});

describe('channel selection', () => {
  it('reads prereleases only on the next channel', async () => {
    const { allowsPrerelease } = await import('./auto-update');
    expect(allowsPrerelease('stable')).toBe(false);
    expect(allowsPrerelease('next')).toBe(true);
  });

  it.each<[ReleaseChannel, string, boolean]>([
    ['stable', '1.2.3', true],
    ['stable', '1.3.0-next.1', false],
    ['next', '1.3.0-next.2', true],
    ['next', '1.3.0', false],
    ['stable', '1.3.0-beta.1', false],
    ['next', 'not-a-version', false],
  ])('%s accepts %s: %s', async (channel, version, expected) => {
    const { onChannel } = await import('./auto-update');
    expect(onChannel(channel, version)).toBe(expected);
  });

  it.each<[ReleaseChannel, boolean, string, string]>([
    ['stable', false, '1.2.3', '1.3.0-next.1'],
    ['next', true, '1.3.0-next.2', '1.3.0'],
  ])(
    'configures the %s app explicitly and refuses the other channel',
    async (channel, allowPrerelease, own, other) => {
      await start('darwin', channel);
      expect(mocks.autoUpdater).toMatchObject({
        autoDownload: true,
        allowPrerelease,
        allowDowngrade: false,
      });
      const supported = mocks.autoUpdater.isUpdateSupported;
      await expect(supported({ version: own })).resolves.toBe(true);
      await expect(supported({ version: other })).resolves.toBe(false);
      // electron-updater's own check (the minimum system version) still decides.
      mocks.defaultSupported.mockReturnValueOnce(false);
      await expect(supported({ version: own })).resolves.toBe(false);
    },
  );
});

describe('the scheduled check', () => {
  it('downloads in the background on an install that updates itself', async () => {
    const { check } = await start('linux', 'stable', appImage);
    expect(mocks.appImageUpdaters.count).toBe(1);
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it.each<[string, NodeJS.Platform, Record<string, string>]>([
    ['Windows', 'win32', {}],
    ['a .deb install', 'linux', {}],
  ])('only announces on %s', async (_name, platform, env) => {
    const { check } = await start(platform, 'stable', env);
    await check();
    expect(mocks.autoUpdater.autoDownload).toBe(false);
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
  });

  it('only announces for a macOS app outside the Applications folder', async () => {
    mocks.inApplications.current = false;
    const { check, invoke } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
    expect(invoke(GET)).toMatchObject({ available: false });
  });

  it('only announces for an AppImage in a folder it cannot write to', async () => {
    mocks.readOnlyFolders.add('/home/me');
    const { check } = await start('linux', 'stable', appImage);
    await check();
    expect(mocks.appImageUpdaters.count).toBe(0);
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it('sends a constant in place of the per-install id', async () => {
    await start('darwin');
    expect(mocks.autoUpdater.requestHeaders).toEqual({
      'x-user-staging-id': '0',
    });
  });

  it('gives up on an updater that never answers, so later checks still run', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.autoUpdater.checkForUpdates.mockReturnValue(
      new Promise(() => undefined),
    );
    const { check } = await start('darwin');
    const first = check();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    await first;
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });

    void check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('runs one check at a time', async () => {
    let finish: (value: null) => void = () => undefined;
    mocks.autoUpdater.checkForUpdates.mockReturnValue(
      new Promise((resolve) => (finish = resolve)),
    );
    const { check } = await start('darwin');
    const both = Promise.all([check(), check()]);
    finish(null);
    await both;
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('only announces for a Homebrew cask', async () => {
    mocks.files.set('/opt/homebrew/Caskroom/trinity-chat', '');
    const { check } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it('only announces for a Homebrew cask under a prefix it cannot know', async () => {
    mocks.quarantine.current = '0181;65a1b2c3;Homebrew Cask;0A1B2C3D';
    const { check, invoke } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
    expect(invoke(GET)).toMatchObject({ available: false });
  });

  it('asks about Homebrew only where the app would otherwise update itself', async () => {
    mocks.inApplications.current = false;
    await start('darwin');
    expect(mocks.xattrReads.count).toBe(0);

    mocks.inApplications.current = true;
    await start('darwin');
    expect(mocks.xattrReads.count).toBe(1);
  });

  it('only announces while the setting is off', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    const { check } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the check', () => Promise.reject(new Error('offline\n<feed/>'))],
    [
      // On macOS: the system updater refused the downloaded update.
      'the download',
      () =>
        Promise.resolve({
          updateInfo: { version: '1.3.0' },
          downloadPromise: Promise.reject(new Error('disk')),
        }),
    ],
  ])(
    'falls back to the notice and offers no restart when %s fails',
    async (_name, outcome) => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      mocks.autoUpdater.checkForUpdates.mockImplementation(outcome);
      const { module, check } = await start('darwin');
      await check();
      expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
      expect(module.updateReady()).toBe(false);
      expect(mocks.menuItem.visible).toBe(false);
      expect(mocks.notifications).toHaveLength(0);
      expect(String(warn.mock.calls[0][1])).not.toContain('<feed/>');

      // The next check tries again.
      await check();
      expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    },
  );
});

describe('a downloaded update', () => {
  const FILE = '/home/me/.cache/trinity-updater/pending/Trinity-1.3.0.AppImage';
  const downloaded = (version: string) => ({
    updateInfo: { version },
    downloadPromise: Promise.resolve([FILE]),
  });
  const emit = (event: string) =>
    (mocks.electronListeners.get(event) as () => void)();
  const quit = () => (mocks.appListeners.get('before-quit') as () => void)();

  it('offers a restart in the menu and a notification, and never restarts by itself', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(
      downloaded('1.3.0-next.2'),
    );
    const { module, check } = await start('linux', 'next', appImage);
    module.restartToUpdate();
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();

    await check();
    expect(module.updateReady()).toBe(true);
    expect(mocks.menuItem.visible).toBe(true);
    expect(mocks.notifications[0].options.title).toBe(
      'Trinity Chat Next 1.3.0-next.2 is ready to install',
    );
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();

    // Nothing more to fetch while an update waits.
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);

    mocks.notifications[0].click?.();
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('on macOS waits until the system updater has accepted the update', async () => {
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(downloaded('1.3.0'));
    const { module, check } = await start('darwin');
    await check();
    // The download promise only says the system updater fetched the file.
    expect(module.updateReady()).toBe(false);
    expect(mocks.notifications).toHaveLength(0);

    emit('update-downloaded');
    expect(module.updateReady()).toBe(true);
    expect(mocks.menuItem.visible).toBe(true);
    expect(mocks.notifications).toHaveLength(1);
  });

  it('on macOS falls back to the notice when the system updater refuses the update', async () => {
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(downloaded('1.3.0'));
    const { module, check } = await start('darwin');
    // An error with nothing handed over belongs to the check, which reports it itself.
    emit('error');
    expect(mocks.notice).not.toHaveBeenCalled();

    await check();
    emit('error');
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
    emit('update-downloaded');
    expect(module.updateReady()).toBe(false);

    // The next check tries again.
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('lets the window close only once the install really starts', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(downloaded('1.3.0'));
    const { module, check } = await start('linux', 'stable', appImage);
    await check();

    // A quitAndInstall that fails must leave close-to-tray as it was.
    // Lets an earlier test's restart finish its own check first.
    await new Promise((resolve) => setImmediate(resolve));
    mocks.notice.mockClear();
    module.restartToUpdate();
    expect(mocks.setQuitting).not.toHaveBeenCalled();
    expect(mocks.releaseLock).not.toHaveBeenCalled();

    // electron-updater only logs that failure, so the download notice takes over.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.notice).toHaveBeenCalledTimes(1);

    emit('before-quit-for-update');
    module.restartToUpdate();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.notice).toHaveBeenCalledTimes(1);
    expect(mocks.setQuitting).toHaveBeenCalledTimes(1);
    // The new AppImage is already starting and needs the single-instance lock.
    expect(mocks.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('keeps the single-instance lock on macOS, where the app is relaunched after it exits', async () => {
    await start('darwin');
    emit('before-quit-for-update');
    expect(mocks.setQuitting).toHaveBeenCalledTimes(1);
    expect(mocks.releaseLock).not.toHaveBeenCalled();
  });

  it('never installs an AppImage whose download has been deleted', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockResolvedValue(downloaded('1.3.0'));
    const { module, check } = await start('linux', 'stable', appImage);
    await check();
    quit();
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(true);

    // Installing now would delete the running AppImage and move nothing into its place.
    mocks.files.delete(FILE);
    module.restartToUpdate();
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    expect(module.updateReady()).toBe(false);
    expect(mocks.menuItem.visible).toBe(false);
    quit();
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false);

    // The next check downloads it again and installing on quit is back.
    mocks.files.set(FILE, '');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(module.updateReady()).toBe(true);
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(true);
  });
});

describe('Help → Check for Updates…', () => {
  const FILE = '/home/me/.cache/trinity-updater/pending/Trinity-1.3.0.AppImage';
  const found = () => ({
    updateInfo: { version: '1.3.0' },
    downloadPromise: Promise.resolve([FILE]),
  });

  it.each<[string, NodeJS.Platform, Record<string, string>]>([
    ['Windows', 'win32', {}],
    ['a .deb install', 'linux', {}],
  ])('keeps the notice and its dialogs on %s', async (_name, platform, env) => {
    const { module } = await start(platform, 'stable', env);
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: true });
  });

  it('keeps the notice while update checks are disabled', async () => {
    mocks.checksEnabled.current = false;
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: true });
  });

  it('says the app is up to date when the updater finds nothing', async () => {
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.upToDate).toHaveBeenCalledOnce();
    expect(mocks.notice).not.toHaveBeenCalled();

    // The answer belonged to the click: the next scheduled check stays silent.
    await mocks.scheduled.check?.();
    expect(mocks.upToDate).toHaveBeenCalledOnce();
  });

  it('downloads the update, says so, then offers the restart in a dialog', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    mocks.dialogResponse.current = 0;
    const { module } = await start('linux', 'stable', appImage);
    await module.checkForUpdatesFromMenu();
    await vi.waitFor(() =>
      expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledOnce(),
    );
    expect(mocks.dialogs).toEqual([
      expect.objectContaining({
        message: 'Trinity Chat 1.3.0 is available',
        detail:
          "It is downloading now. You'll be asked to restart when it's ready.",
      }),
      expect.objectContaining({
        message: 'Trinity Chat 1.3.0 is ready to install',
        buttons: ['Restart to Update', 'Later'],
      }),
    ]);
    expect(mocks.menuItem.visible).toBe(true);
    // The dialog answered; a notification would say the same again.
    expect(mocks.notifications).toHaveLength(0);
  });

  it('on macOS offers the restart once the system updater has accepted the update', async () => {
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.dialogs).toHaveLength(1);
    mocks.electronListeners.get('update-downloaded')?.();
    expect(mocks.dialogs.at(-1)?.message).toBe(
      'Trinity Chat 1.3.0 is ready to install',
    );
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('on macOS with the setting off asks the system updater itself, then offers the restart', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    // electron-updater's answer with install-on-quit off: served, not handed to Squirrel.
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => ({
      updateInfo: { version: '1.3.0' },
      downloadPromise: Promise.resolve([]),
    }));
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.nativeCheck).toHaveBeenCalledOnce();
    mocks.electronListeners.get('update-downloaded')?.();
    expect(mocks.dialogs.at(-1)?.message).toBe(
      'Trinity Chat 1.3.0 is ready to install',
    );
    expect(module.updateReady()).toBe(true);
  });

  it('on macOS leaves the system updater to electron-updater while the setting is on', async () => {
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.nativeCheck).not.toHaveBeenCalled();
  });

  it('leaves a bundle macOS is checking alone, and keeps its answer for the click', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module, check, invoke } = await start('darwin');
    await module.checkForUpdatesFromMenu();

    // Neither a scheduled check nor the setting switched on starts a second run.
    await check();
    invoke(SET, true);
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.nativeCheck).toHaveBeenCalledTimes(1);
    expect(mocks.notice).not.toHaveBeenCalled();

    mocks.electronListeners.get('update-downloaded')?.();
    expect(mocks.dialogs.at(-1)?.message).toBe(
      'Trinity Chat 1.3.0 is ready to install',
    );
  });

  it('keeps later background checks silent and on the setting when macOS never answers', async () => {
    vi.useFakeTimers();
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module, check } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.dialogs).toHaveLength(1);

    vi.advanceTimersByTime(5 * 60 * 1000);
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
    expect(mocks.dialogs).toHaveLength(1);
  });

  it('checks afresh for a click once macOS has kept a bundle too long', async () => {
    vi.useFakeTimers();
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5 * 60 * 1000);
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('on macOS treats "no update" from the system updater as a refusal', async () => {
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    mocks.electronListeners.get('update-not-available')?.();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: true });

    // Nothing is pending any more: the next click runs the updater again.
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('tells a click made during a background download that it is downloading', async () => {
    mocks.files.set(FILE, '');
    let finish: ((files: string[]) => void) | undefined;
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => ({
      updateInfo: { version: '1.3.0' },
      downloadPromise: new Promise<string[]>((resolve) => (finish = resolve)),
    }));
    const { module, check } = await start('linux', 'stable', appImage);
    const scheduled = check();
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(mocks.dialogs).toHaveLength(0);

    const clicked = module.checkForUpdatesFromMenu();
    expect(mocks.dialogs.map((entry) => entry.detail)).toEqual([
      "It is downloading now. You'll be asked to restart when it's ready.",
    ]);
    finish?.([FILE]);
    await Promise.all([scheduled, clicked]);
    expect(mocks.dialogs.at(-1)?.message).toBe(
      'Trinity Chat 1.3.0 is ready to install',
    );
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('checks again when the restart is chosen for a download that has vanished', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    mocks.dialogResponse.current = 0;
    const { module, check } = await start('linux', 'stable', appImage);
    await check();
    mocks.files.delete(FILE);
    await module.checkForUpdatesFromMenu();
    await vi.waitFor(() =>
      expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2),
    );
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();
  });

  it('shows one failure notice however often the item is chosen', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.autoUpdater.checkForUpdates.mockRejectedValue(new Error('offline'));
    // The dialog stays open.
    mocks.notice.mockReturnValueOnce(new Promise(() => undefined));
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    await module.checkForUpdatesFromMenu();
    expect(mocks.notice).toHaveBeenCalledOnce();
  });

  it('on macOS a second click while the system updater works starts no second run', async () => {
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module, check } = await start('darwin');
    await check();
    await module.checkForUpdatesFromMenu();
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    // Told once that it is on its way, however often the item is chosen.
    expect(mocks.dialogs.map((entry) => entry.message)).toEqual([
      'Trinity Chat 1.3.0 is available',
    ]);

    // The background download's answer now goes to the click: a dialog, no notification.
    mocks.electronListeners.get('update-downloaded')?.();
    expect(mocks.dialogs.at(-1)?.message).toBe(
      'Trinity Chat 1.3.0 is ready to install',
    );
    expect(mocks.notifications).toHaveLength(0);
  });

  it('on macOS answers a refusal by the system updater in the notice’s dialogs', async () => {
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    mocks.electronListeners.get('error')?.();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: true });
  });

  it('shows one restart dialog however often the item is chosen', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module, check } = await start('linux', 'stable', appImage);
    await check();
    void module.checkForUpdatesFromMenu();
    void module.checkForUpdatesFromMenu();
    await module.checkForUpdatesFromMenu();
    expect(mocks.dialogs).toHaveLength(1);
  });

  it('runs one check for two clicks', async () => {
    const { module } = await start('darwin');
    await Promise.all([
      module.checkForUpdatesFromMenu(),
      module.checkForUpdatesFromMenu(),
    ]);
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.upToDate).toHaveBeenCalledOnce();
  });

  it('does not make the next check wait for the notice’s dialog', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.autoUpdater.checkForUpdates.mockRejectedValue(new Error('offline'));
    // The dialog stays open.
    mocks.notice.mockReturnValueOnce(new Promise(() => undefined));
    const { module, check } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    await check();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['on the main window while it shows', true],
    ['on its own while the window is hidden', false],
  ])('opens its dialogs %s', async (_name, visible) => {
    mocks.windowVisible.current = visible;
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.dialogs.map((entry) => entry.parented)).toEqual([visible]);
  });

  it('downloads this one update while the setting is off, without installing it on quit', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module } = await start('linux', 'stable', appImage);
    await module.checkForUpdatesFromMenu();
    expect(module.updateReady()).toBe(true);
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it('offers the restart again, without another check, once an update is ready', async () => {
    mocks.files.set(FILE, '');
    mocks.autoUpdater.checkForUpdates.mockImplementation(async () => found());
    const { module, check } = await start('linux', 'stable', appImage);
    await check();
    await module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.dialogs.map((entry) => entry.message)).toEqual([
      'Trinity Chat 1.3.0 is ready to install',
    ]);
  });

  it('lets a running check finish first, then runs its own', async () => {
    let finish: (value: null) => void = () => undefined;
    mocks.autoUpdater.checkForUpdates.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const { module, check } = await start('darwin');
    const scheduled = check();
    const clicked = module.checkForUpdatesFromMenu();
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    finish(null);
    await Promise.all([scheduled, clicked]);
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(mocks.upToDate).toHaveBeenCalledOnce();
  });

  it('falls back to the notice’s dialogs when the updater fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.autoUpdater.checkForUpdates.mockRejectedValue(new Error('offline'));
    const { module } = await start('darwin');
    await module.checkForUpdatesFromMenu();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: true });

    // Only the click is answered in a dialog.
    await mocks.scheduled.check?.();
    expect(mocks.notice).toHaveBeenLastCalledWith({ manual: false });
  });
});

describe('the settings bridge', () => {
  it('reports whether the install updates itself and the saved choice', async () => {
    const { invoke } = await start('darwin');
    expect(invoke(GET)).toEqual({ available: true, enabled: true });
    const deb = await start('linux');
    expect(deb.invoke(GET)).toEqual({ available: false, enabled: true });
  });

  it('saves the choice and checks at once when switched on', async () => {
    const { invoke } = await start('darwin');
    expect(invoke(SET, false)).toEqual({ kind: 'completed' });
    expect(invoke(GET)).toEqual({ available: true, enabled: false });
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    // Off also stops a downloaded update from installing when the app quits.
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false);

    expect(invoke(SET, true)).toEqual({ kind: 'completed' });
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(true);
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  });

  it('checks nothing when switched on where the install never updates itself', async () => {
    const { invoke } = await start('win32');
    expect(invoke(SET, true)).toEqual({ kind: 'completed' });
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it('starts with installing on quit off while the setting is off', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    await start('darwin');
    expect(mocks.autoUpdater.autoInstallOnAppQuit).toBe(false);
  });

  it('refuses a foreign sender and a malformed value', async () => {
    const { invoke } = await start('darwin');
    const foreign = { id: 'other' };
    expect(invoke(GET, undefined, foreign)).toEqual({
      available: false,
      enabled: false,
    });
    expect(invoke(SET, false, foreign)).toMatchObject({ kind: 'rejected' });
    expect(invoke(SET, 'false')).toMatchObject({ kind: 'rejected' });
    expect(mocks.files.has(PREFS)).toBe(false);
  });
});
