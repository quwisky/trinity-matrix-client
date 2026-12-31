import { app, dialog } from 'electron';
import type {
  BrowserWindow,
  MessageBoxOptions,
  RenderProcessGoneDetails,
} from 'electron';
import { appIdentity } from './app-identity';
import { t } from './i18n';

/** A crash this soon after an automatic reload asks instead of reloading in a loop. */
export const CRASH_LOOP_MS = 60_000;

/**
 * Bring the window back when its renderer crashes or hangs. Release builds have no View ›
 * Reload, so without this a blank or frozen window could only be quit and reopened.
 *
 * - A crash reloads the window at once. A crash within {@link CRASH_LOOP_MS} of a reload
 *   the shell made asks Reload or Quit instead.
 * - A hang asks Reload or Keep Waiting, and the question closes itself if the window
 *   responds again or its renderer exits.
 * - Both questions wait until the window is on screen (shown, restored or focused), so a
 *   window hidden to the tray or minimised is asked when the person comes back to it.
 * - While App lock holds the window transparent, the question opens in a box of its own.
 */
export function watchRendererRecovery(
  win: BrowserWindow,
  now: () => number = Date.now,
): void {
  const contents = win.webContents;
  const { productName } = appIdentity();
  let lastReload = Number.NEGATIVE_INFINITY;
  let question: 'hang' | 'crash' | null = null;
  let stopAsking: AbortController | undefined;
  /** A hang reported while the window was off screen, to ask about when it comes back. */
  let hangDeferred = false;
  /** A crash soon after a reload, to ask about once the window is on screen. */
  let crashedAgain = false;
  /** The renderer was ended for a Reload answer; its exit reloads. */
  let killedOnPurpose = false;
  /** Bumped on every renderer exit, so an answer about the old renderer is dropped. */
  let renderer = 0;

  const onScreen = (): boolean => win.isVisible() && !win.isMinimized();
  /**
   * App lock's show hold keeps the window transparent until a renderer paints its cover
   * (lock-integration.ts), and a sheet on a transparent window may not show on macOS.
   */
  const concealed = (): boolean => {
    try {
      return win.getOpacity() < 1;
    } catch {
      return false;
    }
  };

  const reload = (): void => {
    lastReload = now();
    contents.reload();
  };

  /** The chosen button's index, or undefined when the box failed or was dismissed. */
  const ask = async (
    kind: 'hang' | 'crash',
    options: MessageBoxOptions,
  ): Promise<number | undefined> => {
    question = kind;
    stopAsking = new AbortController();
    const box: MessageBoxOptions = {
      ...options,
      // Without a title, Windows shows `app.name`, which is the internal name.
      title: productName,
      // Plain buttons on Windows, not command links.
      noLink: true,
      signal: stopAsking.signal,
    };
    try {
      // While the window is held transparent, a box of its own, so the question shows.
      const { response } = await (concealed()
        ? dialog.showMessageBox(box)
        : dialog.showMessageBox(win, box));
      return response;
    } catch {
      return undefined;
    } finally {
      question = null;
      stopAsking = undefined;
    }
  };

  /** `shown`: a show, restore or focus event, which proves the window is on screen. */
  const askAfterRepeatedCrash = async (shown = false): Promise<void> => {
    crashedAgain = true;
    if (!shown && !onScreen()) return;
    crashedAgain = false;
    const response = await ask('crash', {
      type: 'error',
      message: t('recovery.crashed', { app: productName }),
      detail: t('recovery.crashedDetail'),
      buttons: [t('recovery.reload'), t('recovery.quit')],
      defaultId: 0,
      // Escape reloads; only an explicit Quit quits.
      cancelId: 0,
    });
    if (response === 1) {
      app.quit();
    } else if (!contents.isDestroyed()) {
      reload();
    }
  };

  const askWhileHung = async (shown = false): Promise<void> => {
    // Asked once per report: after Keep Waiting, Chromium reports a still-hung window
    // again on new input, so returning focus to the window does not reopen the box.
    hangDeferred = !shown && !onScreen();
    if (hangDeferred) return;
    const askedAbout = renderer;
    const response = await ask('hang', {
      type: 'warning',
      message: t('recovery.hung', { app: productName }),
      detail: t('recovery.hungDetail'),
      buttons: [t('recovery.reload'), t('recovery.keepWaiting')],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0 || askedAbout !== renderer || contents.isDestroyed()) {
      return;
    }
    // A renderer that exited while the question was open has already been reloaded, and
    // the counter above dropped this answer; isCrashed() is not consulted because Linux
    // keeps reporting an earlier crash after the reload. A hung renderer cannot run a
    // reload itself, so end it. A reload issued before it is gone is lost, so its exit
    // reloads (reported as killed or crashed, by platform).
    killedOnPurpose = true;
    contents.forcefullyCrashRenderer();
  };

  contents.on(
    'render-process-gone',
    (_event: unknown, details: RenderProcessGoneDetails) => {
      if (details.reason === 'clean-exit' || contents.isDestroyed()) return;
      renderer += 1;
      hangDeferred = false;
      if (killedOnPurpose) {
        // Asked for: reload without the crash-loop check.
        killedOnPurpose = false;
        reload();
        return;
      }
      if (question === 'hang') {
        // The hang question is about a renderer that is gone; reload in its place. This
        // skips the crash-loop check, which would open a second box before this one has
        // closed; a renderer that keeps hanging and crashing is asked about each hang.
        stopAsking?.abort();
        reload();
        return;
      }
      if (question === 'crash') return;
      if (now() - lastReload < CRASH_LOOP_MS) {
        void askAfterRepeatedCrash();
      } else {
        reload();
      }
    },
  );
  // A loaded page means no deliberate exit is still on its way.
  contents.on('did-finish-load', () => {
    killedOnPurpose = false;
  });

  win.on('unresponsive', () => {
    if (!question) void askWhileHung();
  });
  win.on('responsive', () => {
    hangDeferred = false;
    if (question === 'hang') stopAsking?.abort();
  });
  const askIfWaiting = (): void => {
    if (question) return;
    // The event itself shows the window is on screen: isVisible() can stay false on Linux
    // without a window manager, which would otherwise defer the question for good.
    if (crashedAgain) void askAfterRepeatedCrash(true);
    else if (hangDeferred) void askWhileHung(true);
  };
  win.on('show', askIfWaiting);
  win.on('restore', askIfWaiting);
  win.on('focus', askIfWaiting);
}
