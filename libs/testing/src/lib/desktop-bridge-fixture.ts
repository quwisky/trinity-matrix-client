/** Test-only structural mirror of the protocol-v1 Electron preload bridge. */
export interface DesktopBridgeFixture {
  readonly protocolVersion: 1;
  readonly isElectron: true;
  readonly platform: string;
  readonly appIdentity?: {
    readonly channel: 'stable' | 'next';
    readonly deepLinkScheme: string;
    readonly displayName: string;
  } | null;
  readonly negotiate: (operations: readonly string[]) => Promise<unknown>;
  readonly capabilities: {
    readonly deepLinks: {
      readonly subscribe: (callback: (url: string) => void) => () => void;
    };
    readonly notificationPresentation: {
      readonly present: (payload: unknown) => Promise<
        | { readonly kind: 'completed' }
        | {
            readonly kind: 'unavailable';
            readonly reason:
              | 'not-implemented'
              | 'not-supported'
              | 'protocol-mismatch'
              | 'host-rejected';
          }
        | { readonly kind: 'rejected'; readonly diagnostic: { code: string } }
      >;
      readonly withdraw: (
        accountId?: string,
      ) => Promise<{ readonly kind: 'completed' }>;
      readonly subscribeClicks: (
        callback: (destination: {
          readonly accountId: string;
          readonly roomId: string;
          readonly eventId: string;
        }) => void,
      ) => () => void;
    };
    readonly badge: {
      readonly set: (count: number) => Promise<
        | { readonly kind: 'completed' }
        | {
            readonly kind: 'unavailable';
            readonly reason:
              | 'not-implemented'
              | 'not-supported'
              | 'protocol-mismatch'
              | 'host-rejected';
          }
        | { readonly kind: 'rejected'; readonly diagnostic: { code: string } }
      >;
    };
    readonly secureStore: {
      readonly isAvailable: () => Promise<boolean>;
      readonly get: (key: string) => Promise<string | null>;
      readonly read?: (key: string) => Promise<unknown>;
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
      readonly mode: 'row' | 'system' | null;
      readonly setOverlayColors: (colors: {
        color: string;
        symbolColor: string;
      }) => void;
      readonly popupMenu: (at: { x: number; y: number }) => void;
      readonly getSystemTitleBar: () => Promise<{
        saved: boolean;
        active: boolean;
      }>;
      readonly setSystemTitleBar: (value: boolean) => Promise<
        | { readonly kind: 'completed' }
        | {
            readonly kind: 'unavailable';
            readonly reason:
              | 'not-implemented'
              | 'not-supported'
              | 'protocol-mismatch'
              | 'host-rejected';
          }
        | { readonly kind: 'rejected'; readonly diagnostic: { code: string } }
      >;
      readonly relaunch: () => void;
    };
    readonly autoUpdate?: {
      readonly get: () => Promise<{ available: boolean; enabled: boolean }>;
      readonly set: (
        enabled: boolean,
      ) => Promise<
        | { readonly kind: 'completed' }
        | { readonly kind: 'rejected'; readonly diagnostic: { code: string } }
      >;
    };
    readonly userPresence?: {
      readonly support: () => Promise<unknown>;
      readonly verify: (reason: string) => Promise<unknown>;
      readonly setPin: (pin: string) => Promise<unknown>;
      readonly verifyPin: (pin: string) => Promise<unknown>;
      readonly clearPin: () => Promise<unknown>;
    };
    readonly lockIntegration?: {
      readonly setState: (state: {
        readonly enabled: boolean;
        readonly locked: boolean;
        readonly accelerator: string | null;
      }) => void;
      readonly coverPainted: () => void;
      readonly subscribeRequests: (
        callback: (request: 'menu' | 'system-locked' | 'suspended') => void,
      ) => () => void;
    };
  };
}

type CapabilityOverrides = {
  readonly [K in keyof DesktopBridgeFixture['capabilities']]?: Partial<
    DesktopBridgeFixture['capabilities'][K]
  >;
};

export type DesktopBridgeFixtureOverrides = Omit<
  Partial<DesktopBridgeFixture>,
  'capabilities'
> & {
  readonly capabilities?: CapabilityOverrides;
};

/**
 * Build one complete, valid bridge with narrow nested overrides. Protocol evolution
 * therefore changes one fixture instead of forcing unrelated suites to paste partial
 * globals that the production guard would correctly reject.
 */
export function desktopBridgeFixture(
  overrides: DesktopBridgeFixtureOverrides = {},
): DesktopBridgeFixture {
  const defaults: DesktopBridgeFixture = {
    protocolVersion: 1,
    isElectron: true,
    platform: 'linux',
    appIdentity: {
      channel: 'stable',
      deepLinkScheme: 'dev.trinityproject.trinity',
      displayName: 'Trinity Chat',
    },
    negotiate: async () => ({ kind: 'rejected', reason: 'host-rejected' }),
    capabilities: {
      deepLinks: { subscribe: () => () => undefined },
      notificationPresentation: {
        present: async () => ({ kind: 'completed' }),
        withdraw: async () => ({ kind: 'completed' }),
        subscribeClicks: () => () => undefined,
      },
      badge: {
        set: async () => ({ kind: 'completed' }),
      },
      secureStore: {
        isAvailable: async () => false,
        get: async () => null,
        set: async () => false,
        delete: async () => undefined,
      },
      networkCors: {
        setAllowedOrigins: () => undefined,
        allowOrigin: () => undefined,
      },
      location: { approximate: async () => null },
      lifecycle: {
        subscribeVisibility: () => () => undefined,
        releaseMemory: () => undefined,
      },
      titleBar: {
        mode: 'row',
        setOverlayColors: () => undefined,
        popupMenu: () => undefined,
        getSystemTitleBar: async () => ({ saved: false, active: false }),
        setSystemTitleBar: async () => ({ kind: 'completed' }),
        relaunch: () => undefined,
      },
    },
  };
  const capabilities = overrides.capabilities;
  return {
    ...defaults,
    ...overrides,
    capabilities: {
      deepLinks: {
        ...defaults.capabilities.deepLinks,
        ...capabilities?.deepLinks,
      },
      notificationPresentation: {
        ...defaults.capabilities.notificationPresentation,
        ...capabilities?.notificationPresentation,
      },
      badge: { ...defaults.capabilities.badge, ...capabilities?.badge },
      secureStore: {
        ...defaults.capabilities.secureStore,
        ...capabilities?.secureStore,
      },
      networkCors: {
        ...defaults.capabilities.networkCors,
        ...capabilities?.networkCors,
      },
      location: {
        ...defaults.capabilities.location,
        ...capabilities?.location,
      },
      lifecycle: {
        ...defaults.capabilities.lifecycle,
        ...capabilities?.lifecycle,
      },
      titleBar: {
        ...defaults.capabilities.titleBar,
        ...capabilities?.titleBar,
      },
      ...(capabilities?.autoUpdate
        ? {
            autoUpdate: {
              get: async () => ({ available: true, enabled: true }),
              set: async () => ({ kind: 'completed' }),
              ...capabilities.autoUpdate,
            },
          }
        : {}),
      ...(capabilities?.userPresence
        ? {
            userPresence: {
              support: async () => ({
                system: { kind: 'unavailable', reason: 'not-supported' },
                pin: { kind: 'unavailable', reason: 'not-supported' },
              }),
              verify: async () => ({
                kind: 'unavailable',
                reason: 'not-supported',
              }),
              setPin: async () => ({
                kind: 'unavailable',
                reason: 'not-supported',
              }),
              verifyPin: async () => ({ kind: 'unavailable' }),
              clearPin: async () => ({
                kind: 'unavailable',
                reason: 'not-supported',
              }),
              ...capabilities.userPresence,
            },
          }
        : {}),
      ...(capabilities?.lockIntegration
        ? {
            lockIntegration: {
              setState: () => undefined,
              coverPainted: () => undefined,
              subscribeRequests: () => () => undefined,
              ...capabilities.lockIntegration,
            },
          }
        : {}),
    },
  };
}
