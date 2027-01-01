import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock('electron', () => ({
  shell: { openExternal },
  // window.ts (and its ./deep-link import) reference these at module load.
  app: {
    on: vi.fn(),
    whenReady: vi.fn(() => Promise.resolve()),
    isReady: vi.fn(() => false),
    isPackaged: false,
  },
  BrowserWindow: vi.fn(),
}));
vi.mock('./icons', () => ({ windowIconOptions: vi.fn(() => ({})) }));
vi.mock('./app-identity', () => ({
  appIdentity: () => ({
    productName: 'Trinity Chat Next',
    deepLinkScheme: 'dev.trinityproject.trinity.next',
  }),
  releaseChannelArgument: () => '--trinity-release-channel=next',
}));
vi.mock('./context-menu', () => ({ installContextMenu: vi.fn() }));
vi.mock('./renderer-recovery', () => ({ watchRendererRecovery: vi.fn() }));
vi.mock('./window-prefs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./window-prefs')>()),
  readWindowPrefs: vi.fn(() => ({ systemTitleBar: false })),
}));

import { app, BrowserWindow } from 'electron';
import {
  createWindow,
  hardenContents,
  installPermissionPolicy,
  isSystemTitleBarActive,
} from './window';
import { deliverDeepLink } from './deep-link';
import { installContextMenu } from './context-menu';
import { watchRendererRecovery } from './renderer-recovery';
import { readWindowPrefs, titleBarOptions } from './window-prefs';

/** Minimal WebContents fake that records its window-open handler + event listeners. */
function fakeContents() {
  const listeners: Record<string, (...args: unknown[]) => void> = {};
  return {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((evt: string, cb: (...args: unknown[]) => void) => {
      listeners[evt] = cb;
    }),
    emit: (evt: string, ...args: unknown[]) => listeners[evt]?.(...args),
  };
}

describe('hardenContents', () => {
  beforeEach(() => openExternal.mockClear());

  it('denies every window.open, opening only external links externally', () => {
    const c = fakeContents();
    hardenContents(c as never);
    const handler = c.setWindowOpenHandler.mock.calls[0][0] as (a: {
      url: string;
    }) => unknown;

    expect(handler({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledWith('https://example.com');

    // A non-http URL is still denied, but not handed to the OS browser.
    openExternal.mockClear();
    expect(handler({ url: 'trinity://app/rooms' })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('blocks navigation to an external URL and opens it externally instead', () => {
    const c = fakeContents();
    hardenContents(c as never);
    const event = { preventDefault: vi.fn() };
    c.emit('will-navigate', event, 'https://evil.example/phish');

    expect(event.preventDefault).toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith('https://evil.example/phish');
  });

  // The schemes the message sanitizer keeps on links; matrix: and mxc: stay in-app.
  it.each([
    'mailto:alice@example.org',
    'magnet:?xt=urn:btih:c9e15763f722f23e98a29decdfae341b98d53056',
    'ftp://ftp.example.org/pub/file.txt',
  ])('hands a %s link to the operating system', (url) => {
    const c = fakeContents();
    hardenContents(c as never);
    const handler = c.setWindowOpenHandler.mock.calls[0][0] as (a: {
      url: string;
    }) => unknown;
    const event = { preventDefault: vi.fn() };

    c.emit('will-navigate', event, url);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith(url);

    openExternal.mockClear();
    expect(handler({ url })).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenCalledWith(url);
  });

  it.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'matrix:r/room:example.org',
    'mxc://example.org/media',
  ])('never hands %s to the operating system', (url) => {
    const c = fakeContents();
    hardenContents(c as never);
    const handler = c.setWindowOpenHandler.mock.calls[0][0] as (a: {
      url: string;
    }) => unknown;
    const event = { preventDefault: vi.fn() };

    c.emit('will-navigate', event, url);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(handler({ url })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalled();
  });

  describe('subframe navigation to the app origin', () => {
    const main = { url: 'trinity://app/rooms', parent: null };
    const callUrl = 'trinity://app/element-call/index.html?widgetId=w';

    function navigate(frame: unknown, initiator: unknown, url = callUrl) {
      const c = fakeContents();
      hardenContents(c as never);
      const event = {
        preventDefault: vi.fn(),
        url,
        isMainFrame: false,
        frame,
        initiator,
      };
      c.emit('will-frame-navigate', event);
      return event.preventDefault;
    }

    it('lets the app document load the call into its own iframe', () => {
      const frame = { url: 'about:blank', parent: main };
      expect(navigate(frame, main)).not.toHaveBeenCalled();
    });

    it('lets the call frame navigate itself', () => {
      const frame = { url: callUrl, parent: main };
      expect(navigate(frame, frame)).not.toHaveBeenCalled();
    });

    it('stops a remote widget frame navigating itself to the app', () => {
      const frame = { url: 'https://widgets.example/w', parent: main };
      expect(navigate(frame, frame)).toHaveBeenCalled();
    });

    it('stops an app page loading in a frame nested under a remote one', () => {
      const remote = { url: 'https://widgets.example/w', parent: main };
      const frame = { url: 'about:blank', parent: remote };
      expect(navigate(frame, remote)).toHaveBeenCalled();
    });

    it('stops an app-origin subframe navigation with no initiator', () => {
      const frame = { url: 'about:blank', parent: main };
      expect(navigate(frame, null)).toHaveBeenCalled();
    });

    it('leaves remote subframe navigations alone', () => {
      const frame = { url: 'about:blank', parent: main };
      expect(
        navigate(frame, frame, 'https://widgets.example/w'),
      ).not.toHaveBeenCalled();
    });
  });

  describe('subframe redirect', () => {
    function redirect(url: string, isMainFrame = false) {
      const c = fakeContents();
      hardenContents(c as never);
      const event = { preventDefault: vi.fn(), url, isMainFrame };
      c.emit('will-redirect', event);
      return event.preventDefault;
    }

    // The app starts a widget's first load, so only the redirect shows where it ends up.
    it('stops a server redirecting its frame to the app', () => {
      expect(
        redirect('trinity://app/element-call/index.html?widgetId=w'),
      ).toHaveBeenCalled();
    });

    it('leaves redirects to other sites alone', () => {
      expect(redirect('https://widgets.example/w')).not.toHaveBeenCalled();
    });
  });

  it('blocks webview attachment', () => {
    const c = fakeContents();
    hardenContents(c as never);
    const event = { preventDefault: vi.fn() };
    c.emit('will-attach-webview', event);
    expect(event.preventDefault).toHaveBeenCalled();
  });
});

describe('installPermissionPolicy', () => {
  function fakeSession() {
    return {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    };
  }

  const appContents = { getURL: () => 'trinity://app/rooms' };
  const remoteContents = { getURL: () => 'https://widgets.example/' };

  it('allows the trusted main frame to request persistent storage', () => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const request = s.setPermissionRequestHandler.mock.calls[0][0];
    const granted = vi.fn();

    request(appContents, 'persistent-storage', granted, {
      isMainFrame: true,
      requestingUrl: 'trinity://app/rooms',
    });

    expect(granted).toHaveBeenCalledWith(true);
  });

  it('allows only the trusted main frame to use app capabilities', () => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const request = s.setPermissionRequestHandler.mock.calls[0][0] as (
      c: unknown,
      p: string,
      cb: (ok: boolean) => void,
      d?: {
        mediaTypes?: string[];
        isMainFrame?: boolean;
        requestingUrl?: string;
      },
    ) => void;
    const decide = (
      permission: string,
      details: {
        mediaTypes?: string[];
        isMainFrame?: boolean;
        requestingUrl?: string;
      } = { isMainFrame: true, requestingUrl: 'trinity://app/rooms' },
      contents: unknown = appContents,
    ) => {
      let granted: boolean | undefined;
      request(contents, permission, (ok) => (granted = ok), {
        isMainFrame: true,
        requestingUrl: 'trinity://app/rooms',
        ...details,
      });
      return granted;
    };

    expect(decide('media', { mediaTypes: ['audio'] })).toBe(true); // mic
    expect(decide('media', { mediaTypes: ['video'] })).toBe(true); // QR camera
    expect(decide('media', { mediaTypes: ['audio', 'video'] })).toBe(true);
    expect(decide('geolocation')).toBe(true);
    expect(decide('clipboard-sanitized-write')).toBe(true);
    expect(decide('fullscreen')).toBe(true); // video player's fullscreen button
    expect(decide('fullscreen', { isMainFrame: false })).toBe(false);
    expect(
      decide('fullscreen', {
        isMainFrame: true,
        requestingUrl: 'https://widgets.example/',
      }),
    ).toBe(false);
    expect(decide('notifications')).toBe(false);
    expect(decide('clipboard-read')).toBe(false);
    expect(decide('openExternal')).toBe(false);
    expect(decide('media', { mediaTypes: ['audio'], isMainFrame: false })).toBe(
      false,
    );
    expect(decide('clipboard-sanitized-write', { isMainFrame: false })).toBe(
      false,
    );
    expect(
      decide('clipboard-sanitized-write', {
        isMainFrame: true,
        requestingUrl: 'https://widgets.example/',
      }),
    ).toBe(false);
    expect(decide('geolocation', undefined, remoteContents)).toBe(false);
    expect(decide('clipboard-sanitized-write', undefined, remoteContents)).toBe(
      false,
    );
  });

  it('allows the trusted main frame to query persistent storage', () => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const check = s.setPermissionCheckHandler.mock.calls[0][0];

    expect(
      check(appContents, 'persistent-storage', 'trinity://app', {
        isMainFrame: true,
        requestingUrl: 'trinity://app/rooms',
      }),
    ).toBe(true);
  });

  it.each([
    ['child frame', appContents, 'trinity://app/rooms', false],
    ['remote requesting URL', appContents, 'https://widgets.example/', true],
    ['remote contents', remoteContents, 'trinity://app/rooms', true],
    ['missing requesting URL', appContents, undefined, true],
    ['missing frame identity', appContents, 'trinity://app/rooms', undefined],
    ['spoofed host', appContents, 'trinity://app.evil/rooms', true],
    ['URL credentials', appContents, 'trinity://user@app/rooms', true],
  ])(
    'denies persistent storage for %s',
    (_name, contents, url, isMainFrame) => {
      const s = fakeSession();
      installPermissionPolicy(s as never);
      const request = s.setPermissionRequestHandler.mock.calls[0][0];
      const check = s.setPermissionCheckHandler.mock.calls[0][0];
      const granted = vi.fn();
      const details = { isMainFrame, requestingUrl: url };

      request(contents, 'persistent-storage', granted, details);
      expect(granted).toHaveBeenCalledWith(false);
      expect(check(contents, 'persistent-storage', url, details)).toBe(false);
    },
  );

  it('denies a persistent-storage check without WebContents', () => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const check = s.setPermissionCheckHandler.mock.calls[0][0];

    expect(
      check(null, 'persistent-storage', 'trinity://app', { isMainFrame: true }),
    ).toBe(false);
  });

  it('the sync check handler mirrors the request policy', () => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const check = s.setPermissionCheckHandler.mock.calls[0][0] as (
      c: unknown,
      p: string,
      origin: string,
      details?: { isMainFrame?: boolean },
    ) => boolean;

    expect(
      check(appContents, 'geolocation', 'trinity://app', { isMainFrame: true }),
    ).toBe(true);
    expect(
      check(appContents, 'media', 'trinity://app', { isMainFrame: true }),
    ).toBe(true);
    expect(
      check(appContents, 'clipboard-sanitized-write', 'trinity://app', {
        isMainFrame: true,
      }),
    ).toBe(true);
    expect(
      check(appContents, 'clipboard-read', 'trinity://app', {
        isMainFrame: true,
      }),
    ).toBe(false);
    expect(
      check(appContents, 'media', 'https://widgets.example', {
        isMainFrame: false,
      }),
    ).toBe(false);
    expect(
      check(remoteContents, 'geolocation', 'https://widgets.example', {
        isMainFrame: true,
      }),
    ).toBe(false);
    expect(
      check(remoteContents, 'clipboard-sanitized-write', 'trinity://app', {
        isMainFrame: true,
      }),
    ).toBe(false);
    expect(
      check(
        appContents,
        'clipboard-sanitized-write',
        'https://widgets.example',
        { isMainFrame: true },
      ),
    ).toBe(false);
    expect(
      check(appContents, 'midi', 'trinity://app', { isMainFrame: true }),
    ).toBe(false);
  });

  it.each([
    'geolocation',
    'persistent-storage',
    'clipboard-sanitized-write',
    'fullscreen',
  ])('gives the bundled call frame no %s', (permission) => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const request = s.setPermissionRequestHandler.mock.calls[0][0];
    const check = s.setPermissionCheckHandler.mock.calls[0][0];
    const granted = vi.fn();
    const details = {
      isMainFrame: false,
      requestingUrl: 'trinity://app/element-call/index.html',
    };

    request(appContents, permission, granted, details);
    expect(granted).toHaveBeenCalledWith(false);
    expect(check(appContents, permission, 'trinity://app', details)).toBe(
      false,
    );
  });

  it.each([
    ['the bundled call frame', 'trinity://app/element-call/index.html', true],
    ['a remote widget frame', 'https://widget.example/', false],
    ['an app frame outside the call', 'trinity://app/index.html', false],
  ])('lets %s use the camera and microphone: %s', (_name, url, allowed) => {
    const s = fakeSession();
    installPermissionPolicy(s as never);
    const request = s.setPermissionRequestHandler.mock.calls[0][0];
    const check = s.setPermissionCheckHandler.mock.calls[0][0];
    const granted = vi.fn();
    const details = { isMainFrame: false, requestingUrl: url };

    request(appContents, 'media', granted, details);
    expect(granted).toHaveBeenCalledWith(allowed);
    expect(check(appContents, 'media', new URL(url).origin, details)).toBe(
      allowed,
    );
  });

  it.each([
    [
      'grants',
      'the bundled call frame',
      false,
      'trinity://app/element-call/index.html',
      true,
    ],
    ['refuses', 'the app main frame', true, 'trinity://app/rooms', false],
    [
      'refuses',
      'a remote widget frame',
      false,
      'https://widget.example/',
      false,
    ],
    [
      'refuses',
      'an app frame outside the call',
      false,
      'trinity://app/index.html',
      false,
    ],
  ])(
    '%s screen capture to %s',
    (_verdict, _name, isMainFrame, url, allowed) => {
      const s = fakeSession();
      installPermissionPolicy(s as never);
      const request = s.setPermissionRequestHandler.mock.calls[0][0];
      const granted = vi.fn();

      request(appContents, 'display-capture', granted, {
        isMainFrame,
        requestingUrl: url,
      });
      expect(granted).toHaveBeenCalledWith(allowed);
    },
  );
});

describe('titleBarOptions', () => {
  it('hides the frame with a themed overlay on Windows', () => {
    expect(titleBarOptions('win32', { systemTitleBar: false })).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#0d0d0f', symbolColor: '#dddee1', height: 32 },
    });
  });

  it('hides the frame on Linux', () => {
    expect(titleBarOptions('linux', { systemTitleBar: false })).toMatchObject({
      titleBarStyle: 'hidden',
    });
  });

  it('positions the traffic lights on macOS', () => {
    expect(titleBarOptions('darwin', { systemTitleBar: false })).toEqual({
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 12, y: 10 },
    });
  });

  it('keeps the system title bar when opted in', () => {
    expect(titleBarOptions('linux', { systemTitleBar: true })).toEqual({});
  });
});

/** The BrowserWindow stub createWindow needs; `overrides` add or replace members. */
function fakeWindow<T extends object>(overrides = {} as T) {
  return {
    once: vi.fn(),
    on: vi.fn(),
    loadURL: vi.fn(() => Promise.resolve()),
    setMenuBarVisibility: vi.fn(),
    ...overrides,
    webContents: {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      ipc: { on: vi.fn() },
      ...(overrides as { webContents?: object }).webContents,
    },
  };
}

describe('createWindow title bar', () => {
  const setMenuBarVisibility = vi.fn();
  const originalPlatform = process.platform;

  afterEach(() => {
    setMenuBarVisibility.mockClear();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  function create() {
    let options: Record<string, unknown> = {};
    vi.mocked(BrowserWindow).mockImplementation(function (
      this: unknown,
      opts: unknown,
    ) {
      options = opts as Record<string, unknown>;
      return fakeWindow({ setMenuBarVisibility });
    } as never);
    createWindow();
    return options;
  }

  it.each(['win32', 'linux'] as const)(
    'hides the native menu bar behind the title row on %s',
    (platform) => {
      Object.defineProperty(process, 'platform', { value: platform });
      create();
      expect(setMenuBarVisibility).toHaveBeenCalledExactlyOnceWith(false);
    },
  );

  it('records the title-bar mode the window was created with', () => {
    vi.mocked(readWindowPrefs).mockReturnValueOnce({ systemTitleBar: true });
    create();
    expect(isSystemTitleBarActive()).toBe(true);
    create();
    expect(isSystemTitleBarActive()).toBe(false);
  });

  it('leaves the macOS menu bar alone', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    create();
    expect(setMenuBarVisibility).not.toHaveBeenCalled();
  });

  it('paints the Graphite dark app surface before the renderer loads', () => {
    expect(create()['backgroundColor']).toBe('#0d0d0f');
  });

  it.each([
    [false, true],
    [true, false],
  ])(
    'allows developer tools only outside release builds (packaged %s)',
    (packaged, devTools) => {
      (app as { isPackaged: boolean }).isPackaged = packaged;
      try {
        const webPreferences = create()['webPreferences'] as {
          devTools?: boolean;
        };
        expect(webPreferences.devTools).toBe(devTools);
      } finally {
        (app as { isPackaged: boolean }).isPackaged = false;
      }
    },
  );

  it.each([
    [false, '--trinity-title-bar=row'],
    [true, '--trinity-title-bar=system'],
  ])(
    'tells the renderer the running title-bar mode (system bar %s) and release channel',
    (systemTitleBar, argument) => {
      vi.mocked(readWindowPrefs).mockReturnValueOnce({ systemTitleBar });
      const webPreferences = create()['webPreferences'] as {
        additionalArguments?: string[];
      };
      expect(webPreferences.additionalArguments).toEqual([
        argument,
        '--trinity-release-channel=next',
      ]);
    },
  );

  it('passes the frameless options', () => {
    expect(create()).toMatchObject({
      titleBarStyle: 'hidden',
      autoHideMenuBar: false,
    });
  });

  it('keeps the OS frame and menu bar with the system title bar', () => {
    vi.mocked(readWindowPrefs).mockReturnValueOnce({ systemTitleBar: true });
    const options = create();
    expect(options['titleBarStyle']).toBeUndefined();
    expect(options['autoHideMenuBar']).toBe(false);
    expect(setMenuBarVisibility).not.toHaveBeenCalled();
  });
});

describe('createWindow close requested by the page', () => {
  it('closes the window like a user close, which hides it to the tray', () => {
    const close = vi.fn();
    const ipcOn = vi.fn();
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return fakeWindow({ webContents: { ipc: { on: ipcOn } }, close });
    } as never);
    createWindow();

    const [channel, listener] = ipcOn.mock.calls[0] ?? [];
    expect(channel).toBe('trinity:window:close');
    (listener as () => void)();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('createWindow deep links', () => {
  it('delivers a link that started the app once the page has stopped loading', () => {
    const url = 'dev.trinityproject.trinity.next:/sso-callback?code=abc';
    // Electron reports `did-finish-load` while `isLoadingMainFrame()` is still true.
    let loading = true;
    const send = vi.fn();
    const contents = {
      ...fakeContents(),
      send,
      isLoadingMainFrame: () => loading,
      ipc: { on: vi.fn() },
    };
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return fakeWindow({
        webContents: contents,
        isMinimized: () => false,
        show: vi.fn(),
        focus: vi.fn(),
      });
    } as never);
    createWindow();
    vi.mocked(app.isReady).mockReturnValue(true);
    try {
      deliverDeepLink(url);
      contents.emit('did-finish-load');
      expect(send).not.toHaveBeenCalled();

      loading = false;
      contents.emit('did-stop-loading');
      expect(send).toHaveBeenCalledExactlyOnceWith('deep-link', url);
    } finally {
      vi.mocked(app.isReady).mockReturnValue(false);
    }
  });
});

describe('createWindow helpers', () => {
  it('watches the new window for a crashed or hung renderer', () => {
    const win = fakeWindow();
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return win;
    } as never);
    createWindow();

    expect(watchRendererRecovery).toHaveBeenCalledExactlyOnceWith(win);
  });

  it('gives the new window a right-click menu', () => {
    const win = fakeWindow();
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return win;
    } as never);
    createWindow();

    expect(installContextMenu).toHaveBeenCalledExactlyOnceWith(win);
  });
});

describe('createWindow title', () => {
  it('names the window after the app until the page sets its title', () => {
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return fakeWindow() as never;
    });
    createWindow();
    expect(BrowserWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Trinity Chat Next' }),
    );
  });
});

describe('createWindow visibility', () => {
  function create() {
    const listeners = new Map<string, () => void>();
    const send = vi.fn();
    const win = fakeWindow({
      webContents: { send, isDestroyed: () => false },
      on: vi.fn((event: string, listener: () => void) =>
        listeners.set(event, listener),
      ),
      isVisible: vi.fn(() => true),
      isMinimized: vi.fn(() => false),
    });
    vi.mocked(BrowserWindow).mockImplementation(function () {
      return win;
    } as never);
    createWindow();
    return {
      emit: (event: string) => listeners.get(event)?.(),
      send,
      win,
    };
  }

  const visibility = (send: ReturnType<typeof vi.fn>) =>
    send.mock.calls
      .filter(([channel]) => channel === 'trinity:host:v1:lifecycle:visibility')
      .map(([, value]) => value);

  it.each([
    ['hide', 'hidden'],
    ['minimize', 'hidden'],
    ['show', 'visible'],
    ['restore', 'visible'],
  ])('tells the renderer it is %s', (event, expected) => {
    const { emit, send } = create();

    emit(event);

    expect(send).toHaveBeenCalledExactlyOnceWith(
      'trinity:host:v1:lifecycle:visibility',
      expected,
    );
  });

  it.each(['maximize', 'focus'])(
    'tells the renderer a minimised window is back when it returns through %s alone',
    (event) => {
      // A Windows restore of a maximised window may emit only maximize and focus.
      const { emit, send } = create();
      emit('minimize');
      emit(event);
      expect(visibility(send)).toEqual(['hidden', 'visible']);
    },
  );

  it('does not repeat visible on every focus of a window already on screen', () => {
    const { emit, send } = create();
    emit('focus');
    emit('show');
    emit('focus');
    emit('maximize');
    expect(visibility(send)).toEqual(['visible']);
  });

  it('waits for a window that is still minimised or hidden', () => {
    const { emit, send, win } = create();
    emit('minimize');
    win.isMinimized.mockReturnValue(true);
    emit('focus');
    win.isMinimized.mockReturnValue(false);
    win.isVisible.mockReturnValue(false);
    emit('maximize');
    expect(visibility(send)).toEqual(['hidden']);
  });
});
