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
    updaterListeners: new Map<string, Listener>(),
    notifications: [] as Array<{
      options: { title: string; body: string };
      click?: () => void;
    }>,
    menuItem: { visible: false },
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
      on: vi.fn(),
      checkForUpdates: vi.fn(),
      quitAndInstall: vi.fn(),
    },
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => '/data', getLocale: () => 'en-US' },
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
vi.mock('node:fs', () => ({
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
    productName: mocks.channel.current === 'next' ? 'Trinity Next' : 'Trinity',
  }),
}));
vi.mock('./update-check', () => ({
  checkForUpdates: mocks.notice,
  updateChecksEnabled: () => mocks.checksEnabled.current,
  startUpdateChecks: (check: () => Promise<void>) => {
    mocks.scheduled.check = check;
  },
}));
vi.mock('./window', () => ({
  getMainWindow: () => ({ webContents: mocks.mainContents }),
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
  mocks.updaterListeners.clear();
  mocks.notifications.length = 0;
  mocks.menuItem.visible = false;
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
  });
  mocks.autoUpdater.on.mockReset();
  mocks.autoUpdater.on.mockImplementation((event: string, listener: Listener) =>
    mocks.updaterListeners.set(event, listener),
  );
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
    ...overrides,
  });

  it.each<[string, Partial<Install>, boolean]>([
    ['the macOS app', { platform: 'darwin' }, true],
    ['a Homebrew cask', { platform: 'darwin', homebrewCask: true }, false],
    ['an AppImage', { platform: 'linux', appImage: true }, true],
    ['a .deb install', { platform: 'linux' }, false],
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
    // The other channel's cask says nothing about this app.
    ['stable', '/opt/homebrew/Caskroom/trinity@next', false],
    ['next', '/opt/homebrew/Caskroom/trinity', false],
  ])('%s with %s', async (channel, caskroom, expected) => {
    const { installedByHomebrew } = await import('./auto-update');
    expect(installedByHomebrew(channel, (file) => file === caskroom)).toBe(
      expected,
    );
  });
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
    const { runsFromAppImage } = await import('./auto-update');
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
    expect(mocks.autoUpdater.on).not.toHaveBeenCalled();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
  });

  it('only announces for a Homebrew cask', async () => {
    mocks.files.set('/opt/homebrew/Caskroom/trinity', '');
    const { check } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it('only announces while the setting is off', async () => {
    mocks.files.set(PREFS, JSON.stringify({ downloadAutomatically: false }));
    const { check } = await start('darwin');
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the check', () => Promise.reject(new Error('offline'))],
    [
      'the download',
      () =>
        Promise.resolve({ downloadPromise: Promise.reject(new Error('disk')) }),
    ],
  ])('falls back to the notice when %s fails', async (_name, outcome) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.autoUpdater.checkForUpdates.mockImplementation(outcome);
    const { check } = await start('darwin');
    await check();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith({ manual: false });
  });
});

describe('a downloaded update', () => {
  it('offers a restart in the menu and a notification, and never restarts by itself', async () => {
    const { module, check } = await start('darwin', 'next');
    module.restartToUpdate();
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();

    (mocks.updaterListeners.get('update-downloaded') as Listener)(
      ...([{ version: '1.3.0-next.2' }] as never[]),
    );
    expect(module.updateReady()).toBe(true);
    expect(mocks.menuItem.visible).toBe(true);
    expect(mocks.notifications[0].options.title).toBe(
      'Trinity Next 1.3.0-next.2 is ready to install',
    );
    expect(mocks.autoUpdater.quitAndInstall).not.toHaveBeenCalled();

    // Nothing more to fetch while an update waits.
    await check();
    expect(mocks.autoUpdater.checkForUpdates).not.toHaveBeenCalled();

    mocks.notifications[0].click?.();
    expect(mocks.setQuitting).toHaveBeenCalledBefore(
      mocks.autoUpdater.quitAndInstall,
    );
    expect(mocks.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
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

    expect(invoke(SET, true)).toEqual({ kind: 'completed' });
    expect(mocks.autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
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
