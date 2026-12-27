import { clipboard, Menu } from 'electron';
import type {
  BrowserWindow,
  ContextMenuParams,
  MenuItemConstructorOptions,
} from 'electron';
import { t } from './i18n';
import { EXTERNAL_LINK } from './window';

function itemsFor(
  window: BrowserWindow,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags;
    return [
      { role: 'cut', enabled: canCut },
      { role: 'copy', enabled: canCopy },
      { role: 'paste', enabled: canPaste },
      { type: 'separator' },
      { role: 'selectAll', enabled: canSelectAll },
    ];
  }
  const items: MenuItemConstructorOptions[] = [];
  if (EXTERNAL_LINK.test(params.linkURL)) {
    items.push({
      label: t('contextMenu.copyLink'),
      click: () => clipboard.writeText(params.linkURL),
    });
  }
  if (params.mediaType === 'image' && params.hasImageContents) {
    items.push({
      label: t('contextMenu.copyImage'),
      click: () => window.webContents.copyImageAt(params.x, params.y),
    });
  }
  if (params.selectionText.trim()) items.push({ role: 'copy' });
  return items;
}

/** The right-click menu a browser would show; Electron has none, and the page may open its own. */
export function installContextMenu(window: BrowserWindow): void {
  window.webContents.on('context-menu', (_event, params) => {
    const items = itemsFor(window, params);
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window });
  });
}
