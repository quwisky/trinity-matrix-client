import { beforeAll, describe, expect, it, vi } from 'vitest';

// main.ts runs side-effectfully on import: it acquires the single-instance lock
// (return true so the `else` bootstrap branch runs) and calls
// `app.whenReady().then(cb)`. We capture that `cb` so the test can drive the
// startup sequence deterministically instead of racing microtasks.
// vi.hoisted so these exist when the hoisted vi.mock factories run.
const {
  readyRef,
  requestSingleInstanceLock,
  alignDevelopmentNameOrExit,
  prepareDataFolder,
  hasSwitch,
} = vi.hoisted(() => ({
  readyRef: { cb: undefined as undefined | (() => void) },
  requestSingleInstanceLock: vi.fn(() => true),
  alignDevelopmentNameOrExit: vi.fn(() => true),
  prepareDataFolder: vi.fn(() => true),
  hasSwitch: vi.fn((_name: string) => false),
}));

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock,
    quit: vi.fn(),
    on: vi.fn(),
    setAppUserModelId: vi.fn(),
    // A packaged release build of Trinity Next (appIdentity below).
    isPackaged: true,
    getLocale: () => 'en-US',
    commandLine: { hasSwitch },
    exit: vi.fn(),
    // Return a thenable that captures the ready callback (never auto-invokes it).
    whenReady: vi.fn(() => ({
      then: (cb: () => void) => {
        readyRef.cb = cb;
        return Promise.resolve();
      },
    })),
  },
  dialog: { showErrorBox: vi.fn() },
  powerMonitor: { on: vi.fn() },
  // Sentinel default session — installMatrixCors must receive exactly this.
  session: { defaultSession: { __brand: 'defaultSession' } },
}));

// Stub every sibling module main.ts pulls in, so importing it is pure wiring.
vi.mock('./scheme', () => ({
  registerPrivilegedScheme: vi.fn(),
  registerAppProtocol: vi.fn(),
}));
vi.mock('./spell-check', () => ({ startSpellCheck: vi.fn() }));
vi.mock('./cors', () => ({ installMatrixCors: vi.fn() }));
vi.mock('./screen-share', () => ({ installScreenShare: vi.fn() }));
vi.mock('./client-certificate', () => ({
  registerClientCertificatePrompt: vi.fn(),
}));
vi.mock('./cors-ipc', () => ({ registerCorsIpc: vi.fn() }));
vi.mock('./menu', () => ({ buildMenu: vi.fn() }));
vi.mock('./window', () => ({
  createWindow: vi.fn(),
  focusMainWindow: vi.fn(),
  getMainWindow: vi.fn(),
  hardenContents: vi.fn(),
  installPermissionPolicy: vi.fn(),
  setQuitting: vi.fn(),
}));
vi.mock('./tray', () => ({ createTray: vi.fn() }));
vi.mock('./notifications', () => ({
  maybeSendStartupTestNotification: vi.fn(),
  registerNotificationIpc: vi.fn(),
}));
vi.mock('./secure-store-ipc', () => ({ registerSecureStoreIpc: vi.fn() }));
vi.mock('./geolocation-ipc', () => ({ registerGeolocationIpc: vi.fn() }));
vi.mock('./lifecycle-ipc', () => ({ registerLifecycleIpc: vi.fn() }));
vi.mock('./dock-badge', () => ({ registerDockBadge: vi.fn() }));
vi.mock('./host-capabilities', () => ({
  registerHostCapabilityHandshake: vi.fn(),
}));
vi.mock('./title-bar-ipc', () => ({ registerTitleBarIpc: vi.fn() }));
vi.mock('./user-presence-ipc', () => ({ registerUserPresenceIpc: vi.fn() }));
vi.mock('./lock-integration', () => ({ registerLockIntegration: vi.fn() }));
vi.mock('./auto-update', () => ({ startAutoUpdate: vi.fn() }));
vi.mock('./deep-link', () => ({
  deepLinkFromArgv: vi.fn(),
  deliverDeepLink: vi.fn(),
  processDeepLinkQueue: vi.fn(),
  registerDeepLinkProtocol: vi.fn(),
}));
vi.mock('./data-folder', () => ({ prepareDataFolder }));
vi.mock('./app-identity', () => ({
  alignDevelopmentNameOrExit,
  appIdentity: vi.fn(() => ({
    appId: 'dev.trinityproject.trinity.next',
    internalName: 'Trinity Next',
    productName: 'Trinity Chat Next',
    deepLinkScheme: 'dev.trinityproject.trinity.next',
    displayName: 'Trinity Chat Next',
  })),
}));

import { app, dialog, powerMonitor, session } from 'electron';
import { registerAppProtocol, registerPrivilegedScheme } from './scheme';
import { installMatrixCors } from './cors';
import { startSpellCheck } from './spell-check';
import { installScreenShare } from './screen-share';
import { registerClientCertificatePrompt } from './client-certificate';
import { buildMenu } from './menu';
import { createWindow, getMainWindow } from './window';
import { registerDockBadge } from './dock-badge';
import { registerHostCapabilityHandshake } from './host-capabilities';
import { registerTitleBarIpc } from './title-bar-ipc';
import { registerUserPresenceIpc } from './user-presence-ipc';
import { registerLockIntegration } from './lock-integration';
import { startAutoUpdate } from './auto-update';

/** First invocation-order tick of a mock (a global monotonic counter in vitest,
 * so it's comparable ACROSS different mocks). */
function firstOrder(fn: { mock: { invocationCallOrder: number[] } }): number {
  return fn.mock.invocationCallOrder[0];
}

describe('main bootstrap', () => {
  // main.ts bootstraps once, as an import side effect, and every test below asserts on that
  // one run. Vitest 5 clears mock calls before each test by default, which would erase it.
  vi.setConfig({ clearMocks: false });

  beforeAll(async () => {
    // Importing runs the top-level side effects and captures the ready callback.
    await import('./main');
    // Drive the app.whenReady() body once, synchronously.
    expect(readyRef.cb).toBeTypeOf('function');
    readyRef.cb?.();
  });

  it('acquires the single-instance lock and registers the privileged scheme before ready', () => {
    expect(requestSingleInstanceLock).toHaveBeenCalled();
    // Registered as a top-level side effect (must run before app is ready).
    expect(registerPrivilegedScheme).toHaveBeenCalledTimes(1);
    expect(firstOrder(vi.mocked(registerPrivilegedScheme))).toBeLessThan(
      firstOrder(vi.mocked(registerAppProtocol)),
    );
  });

  it('starts a release build launched without remote debugging', () => {
    expect(hasSwitch).toHaveBeenCalledWith('remote-debugging-port');
    expect(app.exit).not.toHaveBeenCalled();
  });

  it('names an unpackaged run, then settles the data folder, before taking the single-instance lock', () => {
    expect(firstOrder(alignDevelopmentNameOrExit)).toBeLessThan(
      firstOrder(prepareDataFolder),
    );
    expect(firstOrder(prepareDataFolder)).toBeLessThan(
      firstOrder(requestSingleInstanceLock),
    );
  });

  it("attributes Windows notifications to the channel's app ID", () => {
    expect(app.setAppUserModelId).toHaveBeenCalledWith(
      'dev.trinityproject.trinity.next',
    );
  });

  it('builds the menu as a release build when packaged, on the Next channel too', () => {
    expect(buildMenu).toHaveBeenCalledExactlyOnceWith({ packaged: true });
  });

  it('installs the CORS shim on session.defaultSession', () => {
    expect(installMatrixCors).toHaveBeenCalledTimes(1);
    expect(installMatrixCors).toHaveBeenCalledWith(session.defaultSession);
  });

  it('settles spell checking before the menu shows it and the window loads', () => {
    const settled = firstOrder(vi.mocked(startSpellCheck));
    expect(settled).toBeLessThan(firstOrder(vi.mocked(buildMenu)));
    expect(settled).toBeLessThan(firstOrder(vi.mocked(createWindow)));
  });

  it('installs screen sharing on session.defaultSession before creating the window', () => {
    expect(installScreenShare).toHaveBeenCalledExactlyOnceWith(
      session.defaultSession,
    );
    expect(firstOrder(vi.mocked(installScreenShare))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('asks about client certificates before the window loads anything', () => {
    expect(registerClientCertificatePrompt).toHaveBeenCalledOnce();
    expect(firstOrder(vi.mocked(registerClientCertificatePrompt))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('registers the dock-badge IPC handler at startup', () => {
    expect(registerDockBadge).toHaveBeenCalledTimes(1);
  });

  it('registers host negotiation before creating the renderer window', () => {
    expect(registerHostCapabilityHandshake).toHaveBeenCalledTimes(1);
    expect(firstOrder(vi.mocked(registerHostCapabilityHandshake))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('registers the title-bar IPC before creating the renderer window', () => {
    expect(registerTitleBarIpc).toHaveBeenCalledTimes(1);
    expect(firstOrder(vi.mocked(registerTitleBarIpc))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('registers the user-presence IPC before creating the renderer window', () => {
    expect(registerUserPresenceIpc).toHaveBeenCalledTimes(1);
    expect(firstOrder(vi.mocked(registerUserPresenceIpc))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('wires lock integration once, after the window exists so it is watched from the start', () => {
    expect(registerLockIntegration).toHaveBeenCalledExactlyOnceWith({
      buildMenu,
      packaged: true,
      powerMonitor,
      getMainWindow,
    });
    expect(firstOrder(vi.mocked(createWindow))).toBeLessThan(
      firstOrder(vi.mocked(registerLockIntegration)),
    );
  });

  it('installs CORS AFTER registerAppProtocol and BEFORE createWindow', () => {
    // The homeserver-traffic interceptor must be live on the default session
    // before the window loads its URL, and the app protocol must already be
    // serving trinity://app.
    expect(firstOrder(vi.mocked(registerAppProtocol))).toBeLessThan(
      firstOrder(vi.mocked(installMatrixCors)),
    );
    expect(firstOrder(vi.mocked(installMatrixCors))).toBeLessThan(
      firstOrder(vi.mocked(createWindow)),
    );
  });

  it('starts the update check once the window exists', () => {
    expect(startAutoUpdate).toHaveBeenCalledTimes(1);
    expect(firstOrder(vi.mocked(createWindow))).toBeLessThan(
      firstOrder(vi.mocked(startAutoUpdate)),
    );
  });
});

describe('main bootstrap while an older copy runs on the old data folder', () => {
  beforeAll(async () => {
    prepareDataFolder.mockReturnValueOnce(false);
    requestSingleInstanceLock.mockClear();
    vi.mocked(app.quit).mockClear();
    readyRef.cb = undefined;
    vi.resetModules();
    await import('./main');
  });

  it('quits without taking the lock or waiting for ready', () => {
    expect(app.quit).toHaveBeenCalledOnce();
    expect(requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(readyRef.cb).toBeUndefined();
  });
});

describe('main bootstrap under an unknown release channel', () => {
  beforeAll(async () => {
    // alignDevelopmentNameOrExit has shown its error box and called app.exit(1).
    alignDevelopmentNameOrExit.mockReturnValue(false);
    prepareDataFolder.mockClear();
    requestSingleInstanceLock.mockClear();
    readyRef.cb = undefined;
    vi.resetModules();
    await import('./main');
  });

  it('stops before touching the data folder, taking the single-instance lock or waiting for ready', () => {
    expect(prepareDataFolder).not.toHaveBeenCalled();
    expect(requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(readyRef.cb).toBeUndefined();
  });
});

describe('main bootstrap of a release build with remote debugging', () => {
  beforeAll(async () => {
    hasSwitch.mockImplementation((name) => name === 'remote-debugging-port');
    alignDevelopmentNameOrExit.mockClear();
    requestSingleInstanceLock.mockClear();
    readyRef.cb = undefined;
    vi.resetModules();
    await import('./main');
  });

  it('exits before naming the run, taking the single-instance lock or waiting for ready', () => {
    expect(dialog.showErrorBox).toHaveBeenCalledTimes(1);
    expect(app.exit).toHaveBeenCalledWith(1);
    expect(alignDevelopmentNameOrExit).not.toHaveBeenCalled();
    expect(requestSingleInstanceLock).not.toHaveBeenCalled();
    expect(readyRef.cb).toBeUndefined();
  });
});
