import { app, dialog } from 'electron';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { t } from './i18n';
import {
  CHANNEL_IDENTITY,
  releaseChannel,
  type ChannelIdentity,
  type ReleaseChannel,
} from './release-channel';

/** window.ts passes this to preload; preload.ts reads it by string value. */
export const RELEASE_CHANNEL_ARGUMENT = '--trinity-release-channel=';

let channel: ReleaseChannel | undefined;

/**
 * The version that decides this run's channel. A packaged app reports its own. An
 * unpackaged run reads electron/package.json, because `electron dist/main.js` (the E2E
 * launcher) reports Electron's own version instead.
 */
function runningVersion(): string {
  if (app.isPackaged) return app.getVersion();
  const manifest = JSON.parse(
    readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
  ) as { readonly version?: unknown };
  if (typeof manifest.version !== 'string') {
    throw new Error('electron/package.json has no version.');
  }
  return manifest.version;
}

/** This process's release channel. An unknown version shape throws: the app does not start. */
export function appChannel(): ReleaseChannel {
  channel ??= releaseChannel(runningVersion());
  return channel;
}

/** App ID, names and URL scheme of this process's channel. */
export function appIdentity(): ChannelIdentity {
  return CHANNEL_IDENTITY[appChannel()];
}

/** The preload argument that tells the renderer which app it runs in. */
export function releaseChannelArgument(): string {
  return `${RELEASE_CHANNEL_ARGUMENT}${appChannel()}`;
}

/**
 * Resolve this run's channel, so an unknown version shape stops startup, and give an
 * unpackaged run its channel's internal name (Electron picks productName for `electron .`, its
 * own name for `electron dist/main.js`). Packaged apps already carry it. The data folder does
 * not follow the name: see data-folder.ts.
 */
export function alignDevelopmentName(): void {
  const { internalName } = appIdentity();
  if (!app.isPackaged) app.setName(internalName);
}

/**
 * alignDevelopmentName(), or an error box and exit code 1 when the version names no known
 * channel. An uncaught throw would show Electron's generic dialog and leave a windowless
 * process behind on every relaunch (the single-instance lock is not taken yet). The title
 * names no channel, as that is what is unknown. Returns whether startup may continue.
 * dialog.showErrorBox is safe before `ready`.
 */
export function alignDevelopmentNameOrExit(): boolean {
  try {
    alignDevelopmentName();
    return true;
  } catch (error) {
    dialog.showErrorBox(
      t('startup.failed'),
      error instanceof Error ? error.message : String(error),
    );
    app.exit(1);
    return false;
  }
}
