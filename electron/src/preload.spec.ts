import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL_IDENTITY } from './release-channel';

const {
  exposed,
  mainWorldScripts,
  invoke,
  on,
  send,
  removeListener,
  clearCache,
} = vi.hoisted(() => ({
  exposed: { value: undefined as unknown },
  mainWorldScripts: [] as {
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }[],
  invoke: vi.fn<(channel: string, request?: unknown) => Promise<unknown>>(() =>
    Promise.resolve({ kind: 'completed' }),
  ),
  on: vi.fn(),
  send: vi.fn(),
  removeListener: vi.fn(),
  clearCache: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, value: unknown) => {
      exposed.value = value;
    },
    executeInMainWorld: (script: (typeof mainWorldScripts)[number]) => {
      mainWorldScripts.push(script);
    },
  },
  ipcRenderer: { invoke, on, send, removeListener },
  webFrame: { clearCache },
}));

type ExposedBridge = {
  readonly protocolVersion: unknown;
  readonly negotiate: (operations: readonly string[]) => Promise<unknown>;
  readonly capabilities: {
    readonly deepLinks: {
      readonly subscribe: (callback: (url: string) => void) => () => void;
    };
    readonly notificationPresentation: {
      readonly present: (payload: unknown) => Promise<unknown>;
      readonly withdraw: (accountId?: string) => Promise<unknown>;
      readonly subscribeClicks: (
        callback: (destination: unknown) => void,
      ) => () => void;
    };
    readonly badge: { readonly set: (count: number) => Promise<unknown> };
    readonly secureStore: {
      readonly isAvailable: () => Promise<boolean>;
      readonly get: (key: string) => Promise<string | null>;
      readonly read: (key: string) => Promise<unknown>;
      readonly set: (key: string, value: string) => Promise<boolean>;
      readonly delete: (key: string) => Promise<void>;
    };
    readonly networkCors: {
      readonly setAllowedOrigins: (origins: readonly string[]) => void;
      readonly allowOrigin: (origin: string) => void;
    };
    readonly location: {
      readonly approximate: () => Promise<{
        lat: number;
        lng: number;
      } | null>;
    };
    readonly lifecycle: {
      readonly subscribeVisibility: (
        callback: (visibility: 'visible' | 'hidden') => void,
      ) => () => void;
      readonly releaseMemory: () => void;
    };
    readonly titleBar: {
      readonly setOverlayColors: (colors: unknown) => void;
      readonly popupMenu: (at: unknown) => void;
      readonly getSystemTitleBar: () => Promise<unknown>;
      readonly setSystemTitleBar: (value: unknown) => Promise<unknown>;
      readonly relaunch: () => void;
    };
    readonly userPresence: {
      readonly support: () => Promise<unknown>;
      readonly verify: (reason: unknown) => Promise<unknown>;
      readonly setPin: (pin: unknown) => Promise<unknown>;
      readonly verifyPin: (pin: unknown) => Promise<unknown>;
      readonly clearPin: () => Promise<unknown>;
    };
    readonly lockIntegration: {
      readonly setState: (state: unknown) => void;
      readonly coverPainted: () => void;
      readonly subscribeRequests: (
        callback: (request: unknown) => void,
      ) => () => void;
    };
  };
  readonly onDeepLink?: unknown;
  readonly showNotification?: unknown;
  readonly onNotificationClick?: unknown;
  readonly secureStore?: unknown;
  readonly cors?: unknown;
  readonly resolveApproxLocation?: unknown;
  readonly ipcRenderer?: unknown;
};

describe('preload host capabilities', () => {
  let bridge: ExposedBridge;

  beforeAll(async () => {
    await import('./preload');
    bridge = exposed.value as ExposedBridge;
  });

  beforeEach(async () => {
    invoke.mockReset();
    invoke.mockResolvedValueOnce({
      kind: 'rejected',
      reason: 'malformed-request',
    });
    await bridge.negotiate([]);
    invoke.mockImplementation((channel: string, request?: unknown) =>
      Promise.resolve(
        channel === 'trinity:host:v1:negotiate'
          ? acceptedNegotiation(request)
          : { kind: 'completed' },
      ),
    );
    invoke.mockClear();
    on.mockClear();
    send.mockClear();
    removeListener.mockClear();
    clearCache.mockClear();
  });

  it('exposes protocol v1 without leaking ipcRenderer', () => {
    expect(bridge.protocolVersion).toBe(1);
    expect(bridge.ipcRenderer).toBeUndefined();
  });

  it('exposes required grouped capabilities without legacy flat methods', () => {
    expect(Object.keys(bridge.capabilities).sort()).toEqual([
      'autoUpdate',
      'badge',
      'deepLinks',
      'lifecycle',
      'location',
      'lockIntegration',
      'networkCors',
      'notificationPresentation',
      'secureStore',
      'titleBar',
      'userPresence',
    ]);
    expect(bridge.onDeepLink).toBeUndefined();
    expect(bridge.showNotification).toBeUndefined();
    expect(bridge.onNotificationClick).toBeUndefined();
    expect(bridge.secureStore).toBeUndefined();
    expect(bridge.cors).toBeUndefined();
    expect(bridge.resolveApproxLocation).toBeUndefined();
  });

  it('sends a versioned negotiation request', async () => {
    await bridge.negotiate(['badge']);

    expect(invoke).toHaveBeenCalledWith('trinity:host:v1:negotiate', {
      protocolVersion: 1,
      operations: ['badge'],
    });
  });

  it('keeps every privileged group inert before an accepted negotiation', async () => {
    const deepLink = vi.fn();
    const click = vi.fn();

    bridge.capabilities.deepLinks.subscribe(deepLink);
    bridge.capabilities.notificationPresentation.subscribeClicks(click);
    bridge.capabilities.networkCors.allowOrigin('https://matrix.example');

    await expect(bridge.capabilities.badge.set(7)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });
    await expect(
      bridge.capabilities.notificationPresentation.present({}),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });
    await expect(bridge.capabilities.secureStore.isAvailable()).resolves.toBe(
      false,
    );
    // Not granted is not "no such entry": a caller must never treat it as a lost secret.
    await expect(bridge.capabilities.secureStore.read('k')).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(
      bridge.capabilities.location.approximate(),
    ).resolves.toBeNull();
    bridge.capabilities.titleBar.setOverlayColors({
      color: '#121214',
      symbolColor: '#dbdee1',
    });
    bridge.capabilities.titleBar.popupMenu({ x: 8, y: 32 });
    bridge.capabilities.titleBar.relaunch();
    bridge.capabilities.lifecycle.subscribeVisibility(vi.fn());
    bridge.capabilities.lifecycle.releaseMemory();
    bridge.capabilities.lockIntegration.setState({
      enabled: true,
      locked: false,
      accelerator: null,
    });
    bridge.capabilities.lockIntegration.coverPainted();
    bridge.capabilities.lockIntegration.subscribeRequests(vi.fn());
    expect(clearCache).not.toHaveBeenCalled();
    await expect(
      bridge.capabilities.titleBar.getSystemTitleBar(),
    ).resolves.toEqual({ saved: false, active: false });
    await expect(
      bridge.capabilities.titleBar.setSystemTitleBar(true),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'host-rejected' });
    expect(on).not.toHaveBeenCalledWith(
      'notification-click',
      expect.anything(),
    );
    expect(send).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('grants only supported operations from the latest accepted negotiation', async () => {
    await bridge.negotiate(['badge']);
    invoke.mockClear();

    await bridge.capabilities.badge.set(3);
    await expect(bridge.capabilities.secureStore.isAvailable()).resolves.toBe(
      false,
    );
    await expect(
      bridge.capabilities.notificationPresentation.present({}),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });

    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'trinity:host:v1:badge:set',
      3,
    );

    invoke.mockResolvedValueOnce({
      kind: 'rejected',
      reason: 'protocol-mismatch',
    });
    await bridge.negotiate(['badge']);
    invoke.mockClear();
    await expect(bridge.capabilities.badge.set(4)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reads a secret with its absent, unavailable or present state once granted', async () => {
    await bridge.negotiate(['secure-store']);
    invoke.mockClear();
    invoke.mockResolvedValueOnce({ kind: 'unavailable' });

    await expect(bridge.capabilities.secureStore.read('k')).resolves.toEqual({
      kind: 'unavailable',
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'trinity:secure-store:read',
      'k',
    );
  });

  it('ignores an older negotiation that settles after its replacement', async () => {
    const older = deferred<unknown>();
    const newer = deferred<unknown>();
    invoke
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);

    const olderRequest = bridge.negotiate(['secure-store']);
    const newerRequest = bridge.negotiate(['badge']);
    newer.resolve({ kind: 'rejected', reason: 'protocol-mismatch' });
    await newerRequest;
    older.resolve(
      acceptedNegotiation({
        protocolVersion: 1,
        operations: ['secure-store'],
      }),
    );
    await olderRequest;
    invoke.mockClear();

    await expect(bridge.capabilities.secureStore.isAvailable()).resolves.toBe(
      false,
    );
    await expect(bridge.capabilities.badge.set(2)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects hostile badge input before IPC with a secret-safe code', async () => {
    await bridge.negotiate(['badge']);
    invoke.mockClear();
    const result = await bridge.capabilities.badge.set('7' as never);

    expect(result).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'invalid-badge-count' },
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('forwards title-bar requests once the operation is granted', async () => {
    await bridge.negotiate(['title-bar']);
    invoke.mockClear();
    const titleBar = bridge.capabilities.titleBar;

    titleBar.setOverlayColors({ color: '#121214', symbolColor: '#dbdee1' });
    titleBar.popupMenu({ x: 8, y: 32 });
    titleBar.relaunch();
    await titleBar.getSystemTitleBar();
    await titleBar.setSystemTitleBar(true);

    expect(send.mock.calls).toEqual([
      [
        'trinity:host:v1:title-bar:set-overlay',
        { color: '#121214', symbolColor: '#dbdee1' },
      ],
      ['trinity:host:v1:title-bar:popup-menu', { x: 8, y: 32 }],
      ['trinity:host:v1:title-bar:relaunch'],
    ]);
    expect(invoke.mock.calls).toEqual([
      ['trinity:host:v1:title-bar:get-system-title-bar'],
      ['trinity:host:v1:title-bar:set-system-title-bar', true],
    ]);
  });

  it('forwards user-presence requests only once the operation is granted', async () => {
    invoke.mockClear();
    await expect(
      bridge.capabilities.userPresence.verify('Unlock Trinity'),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'not-supported' });
    expect(invoke).not.toHaveBeenCalled();

    await bridge.negotiate(['user-presence']);
    invoke.mockClear();
    await bridge.capabilities.userPresence.support();
    await bridge.capabilities.userPresence.verify('Unlock Trinity');
    await expect(bridge.capabilities.userPresence.verify(7)).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'invalid-presence-reason' },
    });
    expect(invoke.mock.calls).toEqual([
      ['trinity:host:v1:user-presence:support'],
      ['trinity:host:v1:user-presence:verify', { reason: 'Unlock Trinity' }],
    ]);
  });

  it('forwards PIN commands only when granted, without reshaping the PIN', async () => {
    await bridge.negotiate(['user-presence']);
    invoke.mockClear();
    await bridge.capabilities.userPresence.setPin('482913');
    await bridge.capabilities.userPresence.verifyPin('482913');
    await bridge.capabilities.userPresence.clearPin();
    await expect(
      bridge.capabilities.userPresence.verifyPin(482913),
    ).resolves.toEqual({
      kind: 'invalid',
    });
    await expect(
      bridge.capabilities.userPresence.setPin(482913),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'pin-invalid' },
    });
    await expect(
      bridge.capabilities.userPresence.verifyPin('1'.repeat(65)),
    ).resolves.toEqual({ kind: 'invalid' });
    expect(invoke.mock.calls).toEqual([
      ['trinity:host:v1:user-presence:set-pin', { pin: '482913' }],
      ['trinity:host:v1:user-presence:verify-pin', { pin: '482913' }],
      ['trinity:host:v1:user-presence:clear-pin'],
    ]);
  });

  it('answers PIN commands without main before user presence is granted', async () => {
    invoke.mockClear();
    const presence = bridge.capabilities.userPresence;
    await expect(presence.setPin('482913')).resolves.toEqual({
      kind: 'unavailable',
      reason: 'not-supported',
    });
    await expect(presence.verifyPin('482913')).resolves.toEqual({
      kind: 'unavailable',
    });
    await expect(presence.clearPin()).resolves.toEqual({
      kind: 'unavailable',
      reason: 'not-supported',
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('sends lock state and accepts only known lock requests once granted', async () => {
    bridge.capabilities.lockIntegration.setState({
      enabled: true,
      locked: false,
      accelerator: null,
    });
    expect(send).not.toHaveBeenCalled();
    await bridge.negotiate(['lock-integration']);
    send.mockClear();
    bridge.capabilities.lockIntegration.setState({
      enabled: true,
      locked: true,
      accelerator: 'CommandOrControl+Shift+L',
    });
    bridge.capabilities.lockIntegration.setState({ enabled: 'x' });
    bridge.capabilities.lockIntegration.coverPainted();
    expect(send.mock.calls).toEqual([
      [
        'trinity:host:v1:lock-integration:set-state',
        {
          enabled: true,
          locked: true,
          accelerator: 'CommandOrControl+Shift+L',
        },
      ],
      ['trinity:host:v1:lock-integration:cover-painted'],
    ]);
    const received: unknown[] = [];
    bridge.capabilities.lockIntegration.subscribeRequests((request) =>
      received.push(request),
    );
    const listener = on.mock.calls.find(
      ([channel]) => channel === 'trinity:host:v1:lock-integration:request',
    )?.[1] as (event: unknown, request: unknown) => void;
    listener({}, 'menu');
    listener({}, 'shell:execute');
    expect(received).toEqual(['menu']);
  });

  it('removes the same lock request listener on unsubscribe', async () => {
    await bridge.negotiate(['lock-integration']);
    const unsubscribe = bridge.capabilities.lockIntegration.subscribeRequests(
      vi.fn(),
    );
    const listener = on.mock.calls.find(
      ([channel]) => channel === 'trinity:host:v1:lock-integration:request',
    )?.[1];
    expect(listener).toBeTypeOf('function');
    unsubscribe();
    expect(removeListener).toHaveBeenCalledExactlyOnceWith(
      'trinity:host:v1:lock-integration:request',
      listener,
    );
  });

  it('drops malformed title-bar input before IPC', async () => {
    await bridge.negotiate(['title-bar']);
    invoke.mockClear();
    const titleBar = bridge.capabilities.titleBar;

    titleBar.setOverlayColors({ color: 'red', symbolColor: '#dbdee1' });
    titleBar.setOverlayColors({ color: '#121214' });
    titleBar.popupMenu({ x: 8.5, y: 32 });
    titleBar.popupMenu({ x: -1, y: 32 });
    titleBar.popupMenu(null);
    await expect(titleBar.setSystemTitleBar('true')).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'invalid-system-title-bar' },
    });

    expect(send).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('withdraws notifications only once granted', async () => {
    const { withdraw } = bridge.capabilities.notificationPresentation;
    await bridge.negotiate(['badge']);
    invoke.mockClear();
    await expect(withdraw('@me:example.org')).resolves.toEqual({
      kind: 'unavailable',
      reason: 'host-rejected',
    });
    expect(invoke).not.toHaveBeenCalled();

    await bridge.negotiate(['notification-presentation']);
    await withdraw('@me:example.org');
    expect(invoke).toHaveBeenLastCalledWith(
      'trinity:host:v1:notification-presentation:withdraw',
      '@me:example.org',
    );
  });

  it('round-trips only complete typed notification destinations', async () => {
    await bridge.negotiate(['notification-presentation']);
    invoke.mockClear();
    const destination = {
      accountId: '@me:example.org',
      roomId: '!room:example.org',
      eventId: '$event',
    };
    await bridge.capabilities.notificationPresentation.present({
      title: 'Alice',
      body: 'Hello',
      destination,
    });
    expect(invoke).toHaveBeenCalledWith(
      'trinity:host:v1:notification-presentation:present',
      {
        title: 'Alice',
        body: 'Hello',
        tag: undefined,
        destination,
        silent: false,
      },
    );

    const activated = vi.fn();
    const unsubscribe =
      bridge.capabilities.notificationPresentation.subscribeClicks(activated);
    const listener = on.mock.calls.find(
      ([channel]) => channel === 'notification-click',
    )?.[1] as (event: unknown, destination: unknown) => void;
    listener({}, { roomId: 42 });
    listener({}, destination);

    expect(activated).toHaveBeenCalledExactlyOnceWith(destination);

    await bridge.negotiate(['badge']);
    listener({}, destination);
    expect(activated).toHaveBeenCalledOnce();

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith('notification-click', listener);
  });

  it('forwards window visibility only while lifecycle is granted', async () => {
    await bridge.negotiate(['lifecycle']);
    const seen = vi.fn();
    const unsubscribe = bridge.capabilities.lifecycle.subscribeVisibility(seen);
    const listener = on.mock.calls.find(
      ([channel]) => channel === 'trinity:host:v1:lifecycle:visibility',
    )?.[1] as (event: unknown, visibility: unknown) => void;

    listener({}, 'hidden');
    listener({}, 'gone');
    listener({}, 'visible');
    expect(seen.mock.calls).toEqual([['hidden'], ['visible']]);

    await bridge.negotiate(['badge']);
    listener({}, 'hidden');
    expect(seen).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(
      'trinity:host:v1:lifecycle:visibility',
      listener,
    );
  });

  it('tells a new subscriber the window’s current visibility, unless a change came first', async () => {
    await bridge.negotiate(['lifecycle']);
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === 'trinity:host:v1:lifecycle:visibility:current'
          ? 'hidden'
          : { kind: 'completed' },
      ),
    );
    // A renderer reloaded while Trinity sits in the tray hears no change to tell it so.
    const seen = vi.fn();
    bridge.capabilities.lifecycle.subscribeVisibility(seen);
    await Promise.resolve();
    await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith(
      'trinity:host:v1:lifecycle:visibility:current',
    );
    expect(seen.mock.calls).toEqual([['hidden']]);

    // On screen is what a renderer assumes; repeating it would read as a return to the front.
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === 'trinity:host:v1:lifecycle:visibility:current'
          ? 'visible'
          : { kind: 'completed' },
      ),
    );
    const onScreen = vi.fn();
    bridge.capabilities.lifecycle.subscribeVisibility(onScreen);
    await Promise.resolve();
    await Promise.resolve();
    expect(onScreen).not.toHaveBeenCalled();

    // The window came back before main's answer arrived: the answer is older, and dropped.
    invoke.mockImplementation((channel: string) =>
      Promise.resolve(
        channel === 'trinity:host:v1:lifecycle:visibility:current'
          ? 'hidden'
          : { kind: 'completed' },
      ),
    );
    const raced = vi.fn();
    bridge.capabilities.lifecycle.subscribeVisibility(raced);
    const listener = on.mock.calls
      .filter(([channel]) => channel === 'trinity:host:v1:lifecycle:visibility')
      .at(-1)?.[1] as (event: unknown, visibility: unknown) => void;
    listener({}, 'visible');
    await Promise.resolve();
    await Promise.resolve();
    expect(raced.mock.calls).toEqual([['visible']]);
  });

  it('clears the Blink caches on request once lifecycle is granted', async () => {
    await bridge.negotiate(['lifecycle']);

    bridge.capabilities.lifecycle.releaseMemory();

    expect(clearCache).toHaveBeenCalledOnce();
  });

  it('rejects malformed notification destinations before IPC', async () => {
    await bridge.negotiate(['notification-presentation']);
    invoke.mockClear();
    await expect(
      bridge.capabilities.notificationPresentation.present({
        title: 'Alice',
        body: 'Hello',
        destination: { roomId: 42 },
      }),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'invalid-notification-payload' },
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

function acceptedNegotiation(request: unknown): unknown {
  const operations =
    request && typeof request === 'object'
      ? (request as { operations?: unknown }).operations
      : undefined;
  const requested = Array.isArray(operations) ? operations : [];
  return {
    kind: 'accepted',
    protocolVersion: 1,
    operations: Object.fromEntries(
      requested.map((operation) => [operation, { kind: 'supported' }]),
    ),
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('preload title-bar running mode', () => {
  const originalArgv = process.argv;

  async function modeFor(argv: string[]): Promise<unknown> {
    process.argv = [...originalArgv.slice(0, 1), ...argv];
    vi.resetModules();
    await import('./preload');
    process.argv = originalArgv;
    return (exposed.value as { capabilities: { titleBar: { mode: unknown } } })
      .capabilities.titleBar.mode;
  }

  it.each([
    [['--trinity-title-bar=row'], 'row'],
    [['--other', '--trinity-title-bar=system'], 'system'],
  ])('reads %j synchronously, before any negotiation', async (argv, mode) => {
    expect(await modeFor(argv)).toBe(mode);
    expect(invoke).not.toHaveBeenCalledWith(
      'trinity:host:v1:title-bar:get-system-title-bar',
    );
  });

  it.each([[[]], [['--trinity-title-bar=']], [['--trinity-title-bar=frame']]])(
    'reports no mode for %j, so the renderer never draws a row over an OS bar',
    async (argv) => {
      expect(await modeFor(argv)).toBeNull();
    },
  );
});

describe('preload window.close()', () => {
  it('asks main to close the window instead of destroying the page', async () => {
    mainWorldScripts.length = 0;
    vi.resetModules();
    await import('./preload');
    const page = globalThis as { close?: () => unknown };
    vi.stubGlobal('close', () => 'destroyed');
    try {
      for (const { func, args = [] } of mainWorldScripts) func(...args);
      send.mockClear();
      page.close?.();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(send).toHaveBeenCalledExactlyOnceWith('trinity:window:close');
  });
});

describe('preload app identity', () => {
  const originalArgv = process.argv;

  async function identityFor(argv: string[]): Promise<unknown> {
    process.argv = [...originalArgv.slice(0, 1), ...argv];
    try {
      vi.resetModules();
      await import('./preload');
    } finally {
      process.argv = originalArgv;
    }
    return (exposed.value as { appIdentity: unknown }).appIdentity;
  }

  it.each(['stable', 'next'] as const)(
    'reports the %s identity main passed, matching the packaging table',
    async (channel) => {
      const identity = CHANNEL_IDENTITY[channel];
      expect(
        await identityFor([`--trinity-release-channel=${channel}`]),
      ).toEqual({
        channel,
        deepLinkScheme: identity.deepLinkScheme,
        displayName: identity.displayName,
      });
    },
  );

  it.each([
    [[]],
    [['--trinity-release-channel=']],
    [['--trinity-release-channel=beta']],
  ])(
    'reports no identity for %j, so sign-in refuses to guess',
    async (argv) => {
      expect(await identityFor(argv)).toBeNull();
    },
  );
});
