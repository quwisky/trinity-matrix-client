import type {
  HostNotificationDestination,
  HostOperation,
  HostOperationOutcome,
} from '@trinity/runtime/host';

/**
 * The non-privileged bridge the Electron preload exposes as `globalThis.trinityDesktop`;
 * `undefined` on web/PWA and mobile. Every operation stays inert until the latest accepted
 * negotiation grants it, and a rejected or partial renegotiation revokes earlier grants.
 * The preload never leaks `ipcRenderer` or Node.
 */
/** Which installed desktop app this is. Fixed for the process; readable without negotiation. */
export interface TrinityDesktopAppIdentity {
  readonly channel: 'stable' | 'next';
  /** The OS URL scheme this app registered, e.g. `dev.trinityproject.trinity.next`. */
  readonly deepLinkScheme: string;
  /** The display name of a Matrix device this app signs in, e.g. `Trinity Chat Next`. */
  readonly displayName: string;
}

export interface TrinityDesktopBridge {
  readonly protocolVersion: 1;
  /** Always `true` when running inside the Electron shell. */
  readonly isElectron: true;

  /** Host `process.platform` ('darwin' | 'win32' | 'linux' | …). */
  readonly platform: string;

  /**
   * The installed app (Trinity or Trinity Next). Optional so the structural guard still
   * recognises the shell; read it through {@link desktopAppIdentity}.
   */
  readonly appIdentity?: TrinityDesktopAppIdentity | null;

  /** Negotiate a versioned, explicit capability manifest with the validated main process. */
  readonly negotiate: (
    operations: readonly HostOperation[],
  ) => Promise<unknown>;

  capabilities: {
    deepLinks: {
      /** Subscribe to validated OS deep links, replaying any buffered cold-start URL. */
      subscribe: (callback: (url: string) => void) => () => void;
    };
    notificationPresentation: {
      /** Present a validated native notification through the main process. */
      present: (payload: DesktopNotification) => Promise<HostOperationOutcome>;
      /** Close the notifications shown for one account, or for all of them. */
      withdraw: (accountId?: string) => Promise<HostOperationOutcome>;
      /** Subscribe to validated notification activation targets. */
      subscribeClicks: (
        callback: (destination: HostNotificationDestination) => void,
      ) => () => void;
    };
    badge: {
      /** Set the dock/launcher badge; `0` clears it. Main validates and clamps. */
      set: (count: number) => Promise<HostOperationOutcome>;
    };
    /** OS-keychain-backed secret storage owned by the main process. */
    secureStore: {
      isAvailable: () => Promise<boolean>;
      get: (key: string) => Promise<string | null>;
      /**
       * Read with "no entry" kept apart from "cannot decrypt now" (a `SecureStorageRead`,
       * unvalidated). Optional so a shell without it still validates; `get` then stands in.
       */
      read?: (key: string) => Promise<unknown>;
      set: (key: string, value: string) => Promise<boolean>;
      delete: (key: string) => Promise<void>;
    };
    /** Renderer-to-main transport policy, grouped separately from product operations. */
    networkCors: {
      setAllowedOrigins: (origins: readonly string[]) => void;
      allowOrigin: (origin: string) => void;
    };
    location: {
      /** Resolve an opt-in, city-level IP estimate or `null` when unavailable. */
      approximate: () => Promise<{ lat: number; lng: number } | null>;
    };
    /** Window visibility, which `document.visibilityState` never reports in the shell. */
    lifecycle: {
      /** Subscribe to the window leaving (`hidden`) or returning to (`visible`) the screen. */
      subscribeVisibility: (
        callback: (visibility: 'visible' | 'hidden') => void,
      ) => () => void;
      /** Clear Blink's resource caches; call only after memory use went down. */
      releaseMemory: () => void;
    };
    /** Trinity's own title row: overlay colours, the app menu and the system-bar opt-out. */
    titleBar: {
      /**
       * The launch mode, readable at first render without negotiation: `'row'` means Trinity
       * draws its title row. `null` (or anything unexpected from an older shell) means it
       * must not, so the row never covers an OS bar.
       */
      readonly mode: 'row' | 'system' | null;
      /** `#rrggbb` colours for the Windows/Linux window-controls overlay. */
      setOverlayColors: (colors: {
        color: string;
        symbolColor: string;
      }) => void;
      /** Pop the application menu up at integer window coordinates (0–10000). */
      popupMenu: (at: { x: number; y: number }) => void;
      /**
       * `saved` is the stored preference (applies after `relaunch()`); `active` is whether
       * this session's window uses the OS title bar. Rendering reads `mode`.
       */
      getSystemTitleBar: () => Promise<{ saved: boolean; active: boolean }>;
      setSystemTitleBar: (value: boolean) => Promise<HostOperationOutcome>;
      relaunch: () => void;
    };
    /**
     * The "Download updates automatically" setting; optional so an older shell still
     * validates. `available` is false on installs that never update themselves (Windows,
     * .deb, Homebrew, development runs), where the setting has no effect.
     */
    autoUpdate?: {
      get: () => Promise<{ available: boolean; enabled: boolean }>;
      set: (enabled: boolean) => Promise<HostOperationOutcome>;
    };
    /** App lock's system prompt and PIN; optional so an older shell still validates. */
    userPresence?: {
      support: () => Promise<unknown>;
      verify: (reason: string) => Promise<unknown>;
      /** The Trinity PIN: main validates (4–16 ASCII digits), hashes and keeps it. */
      setPin: (pin: string) => Promise<unknown>;
      verifyPin: (pin: string) => Promise<unknown>;
      clearPin: () => Promise<unknown>;
    };
    /** App lock's desktop menu item, OS lock and sleep, and the show hold; optional. */
    lockIntegration?: {
      setState: (state: {
        enabled: boolean;
        locked: boolean;
        accelerator: string | null;
      }) => void;
      coverPainted: () => void;
      subscribeRequests: (
        callback: (request: 'menu' | 'system-locked' | 'suspended') => void,
      ) => () => void;
    };
  };
}

/** Payload for Electron's grouped notification-presentation capability. */
export interface DesktopNotification {
  /** Notification title (e.g. `sender · room`). */
  title: string;
  /** Body / message preview. */
  body: string;
  /**
   * Suppress the OS notification sound. The main process builds its own native
   * notification and never sees the Web `NotificationOptions` `silent`, so without this the
   * "Play a sound" setting would be a no-op on Electron.
   */
  silent?: boolean;
  /**
   * Collapse key: a newer notification with the same tag replaces an open one. Trinity uses
   * `accountId|roomId`, so the same room on two accounts stays two toasts.
   */
  tag?: string;
  /** Exact semantic destination to activate when the notification is clicked. */
  destination: HostNotificationDestination;
}

/** Read the desktop bridge off `globalThis`, or `undefined` on web/mobile. */
export function getTrinityDesktopBridge(): TrinityDesktopBridge | undefined {
  const bridge = (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  if (!bridge || typeof bridge !== 'object') return undefined;
  const candidate = bridge as Partial<TrinityDesktopBridge>;
  const capabilities = candidate.capabilities;
  return candidate.protocolVersion === 1 &&
    candidate.isElectron === true &&
    typeof candidate.platform === 'string' &&
    typeof candidate.negotiate === 'function' &&
    !!capabilities &&
    !!capabilities.deepLinks &&
    typeof capabilities.deepLinks.subscribe === 'function' &&
    !!capabilities.notificationPresentation &&
    typeof capabilities.notificationPresentation.present === 'function' &&
    typeof capabilities.notificationPresentation.withdraw === 'function' &&
    typeof capabilities.notificationPresentation.subscribeClicks ===
      'function' &&
    !!capabilities.badge &&
    typeof capabilities.badge.set === 'function' &&
    !!capabilities.secureStore &&
    typeof capabilities.secureStore.isAvailable === 'function' &&
    typeof capabilities.secureStore.get === 'function' &&
    typeof capabilities.secureStore.set === 'function' &&
    typeof capabilities.secureStore.delete === 'function' &&
    !!capabilities.networkCors &&
    typeof capabilities.networkCors.setAllowedOrigins === 'function' &&
    typeof capabilities.networkCors.allowOrigin === 'function' &&
    !!capabilities.location &&
    typeof capabilities.location.approximate === 'function' &&
    !!capabilities.lifecycle &&
    typeof capabilities.lifecycle.subscribeVisibility === 'function' &&
    typeof capabilities.lifecycle.releaseMemory === 'function' &&
    !!capabilities.titleBar &&
    typeof capabilities.titleBar.setOverlayColors === 'function' &&
    typeof capabilities.titleBar.popupMenu === 'function' &&
    typeof capabilities.titleBar.getSystemTitleBar === 'function' &&
    typeof capabilities.titleBar.setSystemTitleBar === 'function' &&
    typeof capabilities.titleBar.relaunch === 'function'
    ? (bridge as TrinityDesktopBridge)
    : undefined;
}

/**
 * The desktop app's identity. Throws when the shell did not report a valid one: sign-in
 * from Trinity Next must never fall back to stable Trinity's callback scheme.
 */
export function desktopAppIdentity(
  bridge: TrinityDesktopBridge | undefined,
): TrinityDesktopAppIdentity {
  const identity: unknown = bridge?.appIdentity;
  if (identity && typeof identity === 'object') {
    const { channel, deepLinkScheme, displayName } =
      identity as Partial<TrinityDesktopAppIdentity>;
    if (
      (channel === 'stable' || channel === 'next') &&
      typeof deepLinkScheme === 'string' &&
      deepLinkScheme.length > 0 &&
      typeof displayName === 'string' &&
      displayName.length > 0
    ) {
      return { channel, deepLinkScheme, displayName };
    }
  }
  throw new Error('The desktop shell did not report its app identity.');
}

/**
 * Whether this renderer is the Electron shell. Capacitor's `isNativePlatform()` is false on
 * desktop, so code that treats the shell as neither web nor mobile must ask this instead.
 *
 * The preload marker is authoritative; the user-agent token is a fallback because a user
 * agent can be overridden. Not a service: it runs in `bootstrapApplication`'s provider
 * array, before any injector exists.
 */
export function isElectronRenderer(): boolean {
  return (
    !!getTrinityDesktopBridge() ||
    (typeof navigator !== 'undefined' &&
      navigator.userAgent.includes('Electron'))
  );
}
