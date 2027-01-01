import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ChannelIdentity } from './release-channel';

/** Marks an entry as Trinity's own, so one written by hand or by a tool is never replaced. */
const OWN_ENTRY = 'X-Trinity-AppImage=true';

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

/**
 * The desktop entry name Electron derives from the app's name. It looks for that file in
 * `app.setAsDefaultProtocolClient` and gives the windows the same class.
 */
export function desktopEntryId({ internalName }: ChannelIdentity): string {
  return internalName.toLowerCase().replaceAll(' ', '-');
}

/**
 * Give an AppImage a desktop entry, so the system can hand it the sign-in callback. An
 * AppImage installs none, and on Linux a scheme's handler is always an installed entry.
 * Written at every start, because an update renames the image.
 */
export function writeAppImageMenuEntry(
  identity: ChannelIdentity,
  host: { readonly env: NodeJS.ProcessEnv; readonly execPath: string },
): void {
  const { env, execPath } = host;
  const image = env['APPIMAGE'] ?? '';
  if (!runsFromAppImage(env, execPath) || /[\n\r]/.test(image)) return;
  const id = desktopEntryId(identity);
  const name = `${id}.desktop`;
  const dataHome =
    env['XDG_DATA_HOME'] || path.join(env['HOME'] ?? '', '.local', 'share');
  // In the mounted image, so it lasts as long as the window that shows it.
  const icon = path.join(
    path.dirname(execPath),
    'resources/build/notificationIcon.png',
  );
  const file = path.join(dataHome, 'applications', name);
  try {
    // A user's entry hides an installed package's entry of the same name.
    const installed = (env['XDG_DATA_DIRS'] || '/usr/local/share:/usr/share')
      .split(':')
      .some(
        (dir) => dir && fs.existsSync(path.join(dir, 'applications', name)),
      );
    if (installed) return;
    if (
      fs.existsSync(file) &&
      !fs.readFileSync(file, 'utf8').split('\n').includes(OWN_ENTRY)
    ) {
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${identity.productName}`,
        `Exec=${escapeValue(`"${quoted(image)}" %U`)}`,
        // An entry whose image was deleted is ignored.
        `TryExec=${escapeValue(image)}`,
        `Icon=${escapeValue(icon)}`,
        `StartupWMClass=${id}`,
        'NoDisplay=true',
        `MimeType=x-scheme-handler/${identity.deepLinkScheme};`,
        OWN_ENTRY,
        '',
      ].join('\n'),
    );
  } catch (error) {
    console.warn('[deep-link] could not write the AppImage menu entry', error);
  }
}

/** Inside a quoted `Exec` argument: https://specifications.freedesktop.org/desktop-entry-spec/. */
function quoted(argument: string): string {
  return argument.replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%');
}

/** Every string value reads a backslash as the start of an escape. */
function escapeValue(value: string): string {
  return value.replaceAll('\\', '\\\\');
}
