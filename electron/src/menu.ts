import { Menu, shell } from 'electron';
import type { MenuItem, MenuItemConstructorOptions } from 'electron';
import { appIdentity } from './app-identity';
import {
  checkForUpdatesFromMenu,
  RESTART_TO_UPDATE_MENU_ID,
  restartToUpdate,
  updateReady,
} from './auto-update';
import { t } from './i18n';
import { checksSpelling, setChecksSpelling } from './spell-check';

/** What the application menu depends on at build time. */
export interface MenuOptions {
  /** A packaged release build: no developer tools. */
  readonly packaged: boolean;
  /** App lock's menu item; absent until the renderer reports its state. */
  readonly lock?: LockMenuItem;
}

export interface LockMenuItem {
  readonly visible: boolean;
  readonly enabled: boolean;
  /** Electron accelerator syntax, or null while the shortcut is unassigned. */
  readonly accelerator: string | null;
  readonly onLock: () => void;
}

/** Electron's stock macOS app menu, whose own labels would show `app.name`. */
function appMenu(app: string): MenuItemConstructorOptions {
  return {
    role: 'appMenu',
    label: app,
    submenu: [
      { role: 'about', label: t('menu.about', { app }) },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide', label: t('menu.hide', { app }) },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit', label: t('menu.quit', { app }) },
    ],
  };
}

export function buildMenu(options: MenuOptions): void {
  const isMac = process.platform === 'darwin';
  const app = appIdentity().productName;
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu(app)] : []),
    {
      label: t('menu.file'),
      submenu: [
        ...(options.lock?.visible
          ? [
              {
                id: 'lock-trinity',
                label: t('menu.lock', { app }),
                enabled: options.lock.enabled,
                ...(options.lock.accelerator
                  ? { accelerator: options.lock.accelerator }
                  : {}),
                // Shown only: the renderer's shortcut service handles the key on Windows
                // and Linux (macOS registers it regardless; the click locks the same way).
                registerAccelerator: false,
                click: () => options.lock?.onLock(),
              },
              { type: 'separator' as const },
            ]
          : []),
        // Close (Cmd/Ctrl+W) hides the window to the tray. Windows and Linux keep it
        // here because they have no Window menu.
        ...(isMac
          ? [{ role: 'close' as const }]
          : [{ role: 'close' as const }, { role: 'quit' as const }]),
      ],
    },
    {
      // The stock editMenu adds Delete and Paste and Match Style, which repeat Paste in
      // Trinity's plain-text fields, and on macOS Speech, which the system's Spoken
      // Content shortcut (Option+Esc) still covers.
      label: t('menu.edit'),
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'selectAll' },
        ...(isMac
          ? []
          : [
              { type: 'separator' as const },
              {
                id: 'check-spelling',
                label: t('menu.checkSpelling'),
                type: 'checkbox' as const,
                checked: checksSpelling(),
                click: (item: MenuItem) => setChecksSpelling(item.checked),
              },
            ]),
      ],
    },
    {
      label: t('menu.view'),
      submenu: [
        // Release builds have no developer tools and no Reload, a debugging aid;
        // renderer-recovery.ts brings back a crashed or hung window instead. Leaving the
        // roles out also drops their accelerators. window.ts turns devTools off as well.
        ...(options.packaged
          ? []
          : [
              { role: 'reload' as const },
              { role: 'forceReload' as const },
              { role: 'toggleDevTools' as const },
              { type: 'separator' as const },
            ]),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    // On Windows and Linux the stock Window menu is only Minimize and Close: the title bar
    // has both buttons, and File keeps Close's Ctrl+W. Ctrl+M (Minimize) goes with it.
    ...(isMac ? [{ role: 'windowMenu' as const }] : []),
    {
      role: 'help',
      submenu: [
        {
          // Always in the menu, so auto-update.ts can show it without a rebuild.
          id: RESTART_TO_UPDATE_MENU_ID,
          label: t('menu.restartToUpdate'),
          visible: updateReady(),
          click: restartToUpdate,
        },
        {
          label: t('menu.checkForUpdates'),
          click: () => void checkForUpdatesFromMenu(),
        },
        { type: 'separator' },
        {
          label: t('menu.github'),
          click: () =>
            void shell.openExternal(
              'https://github.com/quwisky/trinity-matrix-client',
            ),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
