import { dialog } from 'electron';
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron';
import { appIdentity } from './app-identity';
import { getMainWindow, quitRequested } from './window';

/**
 * A message box on the main window while it shows: an unparented one can block the whole
 * app on macOS. Once the app is quitting nothing opens, and the box counts as cancelled.
 */
export function showMessage(
  options: MessageBoxOptions,
): Promise<MessageBoxReturnValue> {
  if (quitRequested()) {
    return Promise.resolve({
      response: options.cancelId ?? -1,
      checkboxChecked: false,
    });
  }
  // Without a title, Windows shows `app.name`, which is the internal name.
  const box = { title: appIdentity().productName, ...options };
  const win = getMainWindow();
  return win?.isVisible()
    ? dialog.showMessageBox(win, box)
    : dialog.showMessageBox(box);
}
