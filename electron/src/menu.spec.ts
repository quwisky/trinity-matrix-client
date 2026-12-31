import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

const mocks = vi.hoisted(() => ({
  buildFromTemplate: vi.fn((template: unknown) => template),
  setApplicationMenu: vi.fn(),
  openExternal: vi.fn(),
  checkForUpdatesFromMenu: vi.fn(() => Promise.resolve()),
  locale: { current: 'en-US' },
  productName: { current: 'Trinity Chat' },
  updateReady: { current: false },
  restartToUpdate: vi.fn(),
  setChecksSpelling: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getLocale: () => mocks.locale.current },
  Menu: {
    buildFromTemplate: mocks.buildFromTemplate,
    setApplicationMenu: mocks.setApplicationMenu,
  },
  shell: { openExternal: mocks.openExternal },
}));
vi.mock('./auto-update', () => ({
  checkForUpdatesFromMenu: mocks.checkForUpdatesFromMenu,
  RESTART_TO_UPDATE_MENU_ID: 'restart-to-update',
  restartToUpdate: mocks.restartToUpdate,
  updateReady: () => mocks.updateReady.current,
}));
vi.mock('./spell-check', () => ({
  checksSpelling: () => true,
  setChecksSpelling: mocks.setChecksSpelling,
}));
vi.mock('./app-identity', () => ({
  appIdentity: () => ({ productName: mocks.productName.current }),
}));

import { buildMenu } from './menu';

function template(packaged = false): MenuItemConstructorOptions[] {
  buildMenu({ packaged });
  return mocks.buildFromTemplate.mock.calls.at(
    -1,
  )?.[0] as MenuItemConstructorOptions[];
}

const realPlatform = process.platform;
/** Override process.platform for the duration of a test (restored in afterEach). */
function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
}

/** Top-level menus by role or label, in order. */
function menus(): (string | undefined)[] {
  return template().map((item) => item.role ?? item.label);
}

function editRoles(): (string | undefined)[] {
  const edit = template().find((item) => item.label === 'Edit');
  return (edit?.submenu as MenuItemConstructorOptions[]).map(
    (entry) => entry.role ?? entry.type,
  );
}

function helpItems(): MenuItemConstructorOptions[] {
  const help = template().find((item) => item.role === 'help');
  return help?.submenu as MenuItemConstructorOptions[];
}

function viewRoles(packaged: boolean): (string | undefined)[] {
  const view = template(packaged).find((item) => item.label === 'View');
  return (view?.submenu as MenuItemConstructorOptions[]).map(
    (entry) => entry.role,
  );
}

describe('application menu', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    setPlatform(realPlatform);
    mocks.locale.current = 'en-US';
    mocks.productName.current = 'Trinity Chat';
    mocks.updateReady.current = false;
  });

  it('checks for updates on demand from Help', () => {
    const item = helpItems().find(
      (entry) => entry.label === 'Check for Updates…',
    );
    item?.click?.({} as never, undefined, {} as never);
    expect(mocks.checkForUpdatesFromMenu).toHaveBeenCalledOnce();
  });

  it('switches spell checking from Edit, except on macOS', () => {
    const item = () =>
      (
        template().find((entry) => entry.label === 'Edit')
          ?.submenu as MenuItemConstructorOptions[]
      ).find((entry) => entry.label === 'Check Spelling');

    setPlatform('win32');
    expect(item()).toMatchObject({ type: 'checkbox', checked: true });
    item()?.click?.({ checked: false } as never, undefined, {} as never);
    expect(mocks.setChecksSpelling).toHaveBeenCalledExactlyOnceWith(false);

    setPlatform('darwin');
    expect(item()).toBeUndefined();
  });

  it('keeps Restart to Update hidden until an update is downloaded', () => {
    const restart = () =>
      helpItems().find((entry) => entry.id === 'restart-to-update');
    expect(restart()?.visible).toBe(false);

    // A rebuild (App lock's menu item changing) must not hide a waiting update.
    mocks.updateReady.current = true;
    expect(restart()).toMatchObject({
      label: 'Restart to Update',
      visible: true,
    });
    restart()?.click?.({} as never, undefined, {} as never);
    expect(mocks.restartToUpdate).toHaveBeenCalledTimes(1);
  });

  it('links Help to the Trinity repository, not a template leftover', () => {
    const items = helpItems();
    expect(items.some((entry) => entry.label === 'Learn More')).toBe(false);
    items
      .find((entry) => entry.label === 'Trinity Chat on GitHub')
      ?.click?.({} as never, undefined, {} as never);
    expect(mocks.openExternal).toHaveBeenCalledWith(
      'https://github.com/quwisky/trinity-matrix-client',
    );
  });

  it('keeps the developer tools item in development builds', () => {
    expect(viewRoles(false)).toContain('toggleDevTools');
  });

  it('leaves the developer tools item out of release builds', () => {
    const roles = viewRoles(true);
    expect(roles).not.toContain('toggleDevTools');
    expect(roles).toContain('togglefullscreen');
  });

  it('keeps Reload and Force Reload in development builds', () => {
    const roles = viewRoles(false);
    expect(roles).toContain('reload');
    expect(roles).toContain('forceReload');
  });

  it('leaves Reload and Force Reload out of release builds', () => {
    const roles = viewRoles(true);
    expect(roles).not.toContain('reload');
    expect(roles).not.toContain('forceReload');
    // No separator left dangling at the top of the menu.
    expect(roles[0]).toBe('resetZoom');
  });

  it('keeps the standard macOS app and Window menus', () => {
    setPlatform('darwin');
    expect(menus()).toEqual([
      'appMenu',
      'File',
      'Edit',
      'View',
      'windowMenu',
      'help',
    ]);
  });

  it.each([
    [
      'en-US',
      'Trinity Chat',
      ['About Trinity Chat', 'Hide Trinity Chat', 'Quit Trinity Chat'],
    ],
    [
      'hu-HU',
      'Trinity Chat Next',
      [
        'A Trinity Chat Next névjegye',
        'A Trinity Chat Next elrejtése',
        'Kilépés a Trinity Chat Nextből',
      ],
    ],
  ])(
    "keeps the stock macOS app menu but names the app that is shown, in '%s'",
    (locale, productName, [about, hide, quit]) => {
      setPlatform('darwin');
      mocks.locale.current = locale;
      mocks.productName.current = productName;
      // Electron's default appMenu; its roles bring their shortcuts while none is given here.
      expect(template()[0]).toEqual({
        role: 'appMenu',
        label: productName,
        submenu: [
          { role: 'about', label: about },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide', label: hide },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: quit },
        ],
      });
    },
  );

  it('leaves the Window menu out on Windows and Linux, where the title bar has those controls', () => {
    for (const platform of ['win32', 'linux'] as const) {
      setPlatform(platform);
      expect(menus()).toEqual(['File', 'Edit', 'View', 'help']);
    }
  });

  it('offers only the editing commands a plain-text app uses', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      setPlatform(platform);
      expect(editRoles()).toEqual([
        'undo',
        'redo',
        'separator',
        'cut',
        'copy',
        'paste',
        'separator',
        'selectAll',
        ...(platform === 'darwin' ? [] : ['separator', 'checkbox']),
      ]);
    }
  });

  it.each([
    ['Trinity Chat', 'Lock Trinity Chat'],
    ['Trinity Chat Next', 'Lock Trinity Chat Next'],
  ])(
    'puts the lock item first in File in %s, with its shortcut shown but not registered',
    (productName, label) => {
      mocks.productName.current = productName;
      const onLock = vi.fn();
      buildMenu({
        packaged: false,
        lock: {
          visible: true,
          enabled: true,
          accelerator: 'CommandOrControl+Shift+L',
          onLock,
        },
      });
      const file = (
        mocks.buildFromTemplate.mock.calls.at(
          -1,
        )?.[0] as MenuItemConstructorOptions[]
      ).find((item) => item.label === 'File');
      const items = file?.submenu as MenuItemConstructorOptions[];
      expect(items[0]).toMatchObject({
        id: 'lock-trinity',
        label,
        enabled: true,
        accelerator: 'CommandOrControl+Shift+L',
        registerAccelerator: false,
      });
      items[0].click?.({} as never, undefined, {} as never);
      expect(onLock).toHaveBeenCalledOnce();
    },
  );

  /** File's items by role or type, with the lock item by its id. */
  function fileItems(lock?: Parameters<typeof buildMenu>[0]['lock']) {
    buildMenu({ packaged: false, ...(lock ? { lock } : {}) });
    const file = (
      mocks.buildFromTemplate.mock.calls.at(
        -1,
      )?.[0] as MenuItemConstructorOptions[]
    ).find((item) => item.label === 'File');
    return (file?.submenu as MenuItemConstructorOptions[]).map(
      (item) => item.id ?? item.role ?? item.type,
    );
  }

  it('keeps Close in File everywhere, and Quit on Windows and Linux, while the lock is off', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      setPlatform(platform);
      expect(fileItems()).toEqual(
        platform === 'darwin' ? ['close'] : ['close', 'quit'],
      );
      expect(
        fileItems({
          visible: false,
          enabled: false,
          accelerator: null,
          onLock: vi.fn(),
        }),
      ).toEqual(platform === 'darwin' ? ['close'] : ['close', 'quit']);
    }
  });

  it('puts the lock item and a separator above Close and Quit', () => {
    const lock = {
      visible: true,
      enabled: true,
      accelerator: null,
      onLock: vi.fn(),
    };
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      setPlatform(platform);
      expect(fileItems(lock)).toEqual(
        platform === 'darwin'
          ? ['lock-trinity', 'separator', 'close']
          : ['lock-trinity', 'separator', 'close', 'quit'],
      );
    }
  });

  it('omits the accelerator while the shortcut is unassigned', () => {
    buildMenu({
      packaged: false,
      lock: {
        visible: true,
        enabled: false,
        accelerator: null,
        onLock: vi.fn(),
      },
    });
    const file = (
      mocks.buildFromTemplate.mock.calls.at(
        -1,
      )?.[0] as MenuItemConstructorOptions[]
    ).find((item) => item.label === 'File');
    const lock = (file?.submenu as MenuItemConstructorOptions[])[0];
    expect(lock.id).toBe('lock-trinity');
    expect(lock.enabled).toBe(false);
    expect('accelerator' in lock).toBe(false);
  });
});
