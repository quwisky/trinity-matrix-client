import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { IpcRendererEvent } from 'electron';

/**
 * Minimal, non-privileged preload bridge, running in a sandboxed, context-isolated world.
 * The renderer gets no raw Node, filesystem or `ipcRenderer`, only a small explicit API:
 * desktop detection (`trinityDesktop?.isElectron === true`, read by apps/trinity/src/main.ts)
 * and the capabilities main grants after negotiation.
 *
 * Subscriptions pass the callback only the payload (a URL on this app's own deep-link
 * scheme, or the typed account/room/event click destination), never the raw
 * IpcRendererEvent, and return an unsubscribe function. Main re-validates every payload;
 * this bridge grants no privileged capability.
 *
 * `trinityDesktop.appIdentity` is { channel, deepLinkScheme, displayName } for the installed
 * app, or null when main passed no known channel. It is not a privilege and needs no
 * negotiation.
 */
const DEEP_LINK_CHANNEL = 'deep-link';
const SHOW_NOTIFICATION_CHANNEL =
  'trinity:host:v1:notification-presentation:present';
const WITHDRAW_NOTIFICATIONS_CHANNEL =
  'trinity:host:v1:notification-presentation:withdraw';
const NOTIFICATION_CLICK_CHANNEL = 'notification-click';
// Mirrors dock-badge.ts by string value, as the notification channels above mirror theirs.
const SET_BADGE_COUNT_CHANNEL = 'trinity:host:v1:badge:set';
const HOST_NEGOTIATE_CHANNEL = 'trinity:host:v1:negotiate';
// Mirrors window.ts by string value: main reports the window leaving or returning to the screen.
const VISIBILITY_CHANNEL = 'trinity:host:v1:lifecycle:visibility';
const VISIBILITY_QUERY_CHANNEL = 'trinity:host:v1:lifecycle:visibility:current';
// Mirror title-bar-ipc.ts by string value; main re-validates every payload.
const SET_OVERLAY_CHANNEL = 'trinity:host:v1:title-bar:set-overlay';
const POPUP_MENU_CHANNEL = 'trinity:host:v1:title-bar:popup-menu';
const GET_SYSTEM_TITLE_BAR_CHANNEL =
  'trinity:host:v1:title-bar:get-system-title-bar';
const SET_SYSTEM_TITLE_BAR_CHANNEL =
  'trinity:host:v1:title-bar:set-system-title-bar';
const RELAUNCH_CHANNEL = 'trinity:host:v1:title-bar:relaunch';
// Mirror auto-update.ts by string value; main re-validates the sender and the payload.
const GET_AUTO_UPDATE_CHANNEL = 'trinity:host:v1:auto-update:get';
const SET_AUTO_UPDATE_CHANNEL = 'trinity:host:v1:auto-update:set';
// Mirror user-presence-ipc.ts by string value; main re-validates every payload.
const USER_PRESENCE_SUPPORT_CHANNEL = 'trinity:host:v1:user-presence:support';
const USER_PRESENCE_VERIFY_CHANNEL = 'trinity:host:v1:user-presence:verify';
const USER_PRESENCE_SET_PIN_CHANNEL = 'trinity:host:v1:user-presence:set-pin';
const USER_PRESENCE_VERIFY_PIN_CHANNEL =
  'trinity:host:v1:user-presence:verify-pin';
const USER_PRESENCE_CLEAR_PIN_CHANNEL =
  'trinity:host:v1:user-presence:clear-pin';
// A bound on what crosses IPC, not the PIN rule: main alone checks 4–16 ASCII digits.
const PIN_MAX_LENGTH = 64;
// Mirror lock-integration.ts by string value; main re-validates every payload.
const LOCK_SET_STATE_CHANNEL = 'trinity:host:v1:lock-integration:set-state';
const LOCK_COVER_PAINTED_CHANNEL =
  'trinity:host:v1:lock-integration:cover-painted';
const LOCK_REQUEST_CHANNEL = 'trinity:host:v1:lock-integration:request';
const PRESENCE_NOT_SUPPORTED = {
  kind: 'unavailable',
  reason: 'not-supported',
} as const;
// Mirrors window.ts by string value; main only closes the window, as a user close does.
const CLOSE_WINDOW_CHANNEL = 'trinity:window:close';
// window.ts appends the running title-bar mode to argv; anything else means "no row".
const TITLE_BAR_ARGUMENT = '--trinity-title-bar=';
const titleBarArgument = process.argv
  .find((arg) => arg.startsWith(TITLE_BAR_ARGUMENT))
  ?.slice(TITLE_BAR_ARGUMENT.length);
const titleBarMode =
  titleBarArgument === 'row' || titleBarArgument === 'system'
    ? titleBarArgument
    : null;
// window.ts appends the release channel main derived from the app's version; anything else
// means "unknown", which sign-in refuses to guess.
const RELEASE_CHANNEL_ARGUMENT = '--trinity-release-channel=';
// Mirrors CHANNEL_IDENTITY in release-channel.ts by value, as the channel strings above
// mirror main's: a sandboxed preload cannot import it. preload.spec.ts keeps them equal.
const APP_IDENTITIES = {
  stable: {
    channel: 'stable',
    deepLinkScheme: 'dev.trinityproject.trinity',
    displayName: 'Trinity Chat',
  },
  next: {
    channel: 'next',
    deepLinkScheme: 'dev.trinityproject.trinity.next',
    displayName: 'Trinity Chat Next',
  },
} as const;
const releaseChannelArgument = process.argv
  .find((arg) => arg.startsWith(RELEASE_CHANNEL_ARGUMENT))
  ?.slice(RELEASE_CHANNEL_ARGUMENT.length);
const appIdentity =
  releaseChannelArgument === 'stable' || releaseChannelArgument === 'next'
    ? APP_IDENTITIES[releaseChannelArgument]
    : null;
const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

/** Payload accepted by `showNotification`; mirrors core's `DesktopNotification`. */
interface ShowNotificationPayload {
  title: string;
  body: string;
  tag?: string;
  destination: {
    accountId: string;
    roomId: string;
    eventId: string;
  };
  /** Suppress the OS notification sound (the user's "Play a sound" setting is off). */
  silent?: boolean;
}

type NegotiatedOperation =
  | 'authentication-handoff'
  | 'deep-links'
  | 'back'
  | 'file-export'
  | 'notification-presentation'
  | 'location'
  | 'badge'
  | 'secure-store'
  | 'lifecycle'
  | 'updates'
  | 'title-bar'
  | 'user-presence'
  | 'lock-integration'
  | 'screen-privacy';

const unavailableGrant = () =>
  ({ kind: 'unavailable', reason: 'host-rejected' }) as const;

// Listen at preload load, before any page JS, and buffer URLs that arrive before the
// renderer subscribes: main flushes a cold-start deep link on `did-stop-loading`, which can
// precede Angular's registration, and that URL would be lost.
const buffered: string[] = [];
let active: ((url: string) => void) | null = null;
let negotiationAccepted = false;
let grantedOperations = new Set<NegotiatedOperation>();
let negotiationGeneration = 0;

ipcRenderer.on(
  DEEP_LINK_CHANNEL,
  (_event: IpcRendererEvent, url: string): void => {
    if (typeof url !== 'string') {
      return;
    }
    if (active && grantedOperations.has('deep-links')) {
      active(url);
    } else {
      buffered.push(url);
    }
  },
);

function acceptNegotiation(requested: readonly string[], value: unknown): void {
  negotiationAccepted = false;
  grantedOperations = new Set();
  if (!value || typeof value !== 'object') return;
  const result = value as {
    readonly kind?: unknown;
    readonly protocolVersion?: unknown;
    readonly operations?: unknown;
  };
  if (
    result.kind !== 'accepted' ||
    result.protocolVersion !== 1 ||
    !result.operations ||
    typeof result.operations !== 'object'
  ) {
    return;
  }
  negotiationAccepted = true;
  const support = result.operations as Record<string, unknown>;
  for (const operation of requested) {
    const entry = support[operation];
    if (
      entry &&
      typeof entry === 'object' &&
      (entry as { readonly kind?: unknown }).kind === 'supported'
    ) {
      grantedOperations.add(operation as NegotiatedOperation);
    }
  }
  if (grantedOperations.has('deep-links') && active) {
    while (buffered.length > 0) active(buffered.shift() as string);
  }
}

async function negotiate(operations: readonly string[]): Promise<unknown> {
  const generation = ++negotiationGeneration;
  // A new request supersedes every earlier grant at once; its response counts only while
  // it is the latest in flight.
  acceptNegotiation([], undefined);
  try {
    const result = await ipcRenderer.invoke(HOST_NEGOTIATE_CHANNEL, {
      protocolVersion: 1,
      operations,
    });
    if (generation === negotiationGeneration) {
      acceptNegotiation(operations, result);
    }
    return result;
  } catch (error) {
    if (generation === negotiationGeneration) {
      acceptNegotiation([], undefined);
    }
    throw error;
  }
}

// A page's `window.close()` would destroy the renderer, skipping close-to-tray and
// stopping `/sync`. Route it to main, which closes the window like a user close.
contextBridge.executeInMainWorld({
  func: (requestClose: () => void) => {
    // The main world's globalThis is its window; Node typings carry no DOM lib.
    (globalThis as { close?: () => void }).close = () => requestClose();
  },
  args: [() => ipcRenderer.send(CLOSE_WINDOW_CHANNEL)],
});

contextBridge.exposeInMainWorld('trinityDesktop', {
  protocolVersion: 1,
  isElectron: true,
  platform: process.platform,
  // Not a privilege: which installed app this is, known before negotiation.
  appIdentity,
  negotiate,
  capabilities: {
    deepLinks: {
      subscribe(callback: (url: string) => void): () => void {
        if (!grantedOperations.has('deep-links')) return () => undefined;
        active = callback;
        while (buffered.length > 0) {
          callback(buffered.shift() as string);
        }
        return () => {
          if (active === callback) active = null;
        };
      },
    },
    notificationPresentation: {
      present(payload: ShowNotificationPayload): Promise<unknown> {
        if (!grantedOperations.has('notification-presentation')) {
          return Promise.resolve(unavailableGrant());
        }
        if (typeof payload !== 'object' || payload === null) {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-notification-payload' },
          });
        }
        const { title, body, tag, destination, silent } =
          payload as Partial<ShowNotificationPayload>;
        if (!isNotificationDestination(destination)) {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-notification-payload' },
          });
        }
        return ipcRenderer.invoke(SHOW_NOTIFICATION_CHANNEL, {
          title: typeof title === 'string' ? title : '',
          body: typeof body === 'string' ? body : '',
          tag: typeof tag === 'string' ? tag : undefined,
          destination,
          silent: silent === true,
        }) as Promise<unknown>;
      },
      withdraw(accountId?: string): Promise<unknown> {
        if (!grantedOperations.has('notification-presentation')) {
          return Promise.resolve(unavailableGrant());
        }
        return ipcRenderer.invoke(
          WITHDRAW_NOTIFICATIONS_CHANNEL,
          accountId,
        ) as Promise<unknown>;
      },
      subscribeClicks(
        callback: (destination: ShowNotificationPayload['destination']) => void,
      ): () => void {
        if (!grantedOperations.has('notification-presentation')) {
          return () => undefined;
        }
        const listener = (
          _event: IpcRendererEvent,
          destination: unknown,
        ): void => {
          if (!grantedOperations.has('notification-presentation')) return;
          if (isNotificationDestination(destination)) callback(destination);
        };
        ipcRenderer.on(NOTIFICATION_CLICK_CHANNEL, listener);
        return () =>
          ipcRenderer.removeListener(NOTIFICATION_CLICK_CHANNEL, listener);
      },
    },
    badge: {
      set(count: number): Promise<unknown> {
        if (!grantedOperations.has('badge')) {
          return Promise.resolve(unavailableGrant());
        }
        if (typeof count !== 'number') {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-badge-count' },
          });
        }
        return ipcRenderer.invoke(
          SET_BADGE_COUNT_CHANNEL,
          count,
        ) as Promise<unknown>;
      },
    },
    secureStore: {
      isAvailable: (): Promise<boolean> =>
        grantedOperations.has('secure-store')
          ? (ipcRenderer.invoke(
              'trinity:secure-store:available',
            ) as Promise<boolean>)
          : Promise.resolve(false),
      get: (key: string): Promise<string | null> =>
        grantedOperations.has('secure-store')
          ? (ipcRenderer.invoke('trinity:secure-store:get', key) as Promise<
              string | null
            >)
          : Promise.resolve(null),
      // Not granted reads as unavailable, never as absent: absent means a lost secret.
      read: (key: string): Promise<unknown> =>
        grantedOperations.has('secure-store')
          ? (ipcRenderer.invoke(
              'trinity:secure-store:read',
              key,
            ) as Promise<unknown>)
          : Promise.resolve({ kind: 'unavailable' }),
      set: (key: string, value: string): Promise<boolean> =>
        grantedOperations.has('secure-store')
          ? (ipcRenderer.invoke(
              'trinity:secure-store:set',
              key,
              value,
            ) as Promise<boolean>)
          : Promise.resolve(false),
      delete: (key: string): Promise<void> =>
        grantedOperations.has('secure-store')
          ? (ipcRenderer.invoke(
              'trinity:secure-store:delete',
              key,
            ) as Promise<void>)
          : Promise.resolve(),
    },
    networkCors: {
      setAllowedOrigins: (origins: readonly string[]): void => {
        if (!negotiationAccepted) return;
        ipcRenderer.send('trinity:cors:set-allowed-origins', [...origins]);
      },
      allowOrigin: (origin: string): void => {
        if (!negotiationAccepted) return;
        ipcRenderer.send('trinity:cors:allow-origin', origin);
      },
    },
    location: {
      approximate: (): Promise<{ lat: number; lng: number } | null> =>
        grantedOperations.has('location')
          ? (ipcRenderer.invoke('trinity:geolocation:approximate') as Promise<{
              lat: number;
              lng: number;
            } | null>)
          : Promise.resolve(null),
    },
    lifecycle: {
      subscribeVisibility(
        callback: (visibility: 'visible' | 'hidden') => void,
      ): () => void {
        if (!grantedOperations.has('lifecycle')) return () => undefined;
        let heard = false;
        let subscribed = true;
        const deliver = (visibility: unknown): void => {
          if (!subscribed || !grantedOperations.has('lifecycle')) return;
          if (visibility === 'visible' || visibility === 'hidden') {
            callback(visibility);
          }
        };
        const listener = (_event: IpcRendererEvent, visibility: unknown) => {
          heard = true;
          deliver(visibility);
        };
        ipcRenderer.on(VISIBILITY_CHANNEL, listener);
        // Main announces only changes, so a renderer that starts while the window is hidden
        // (reloaded or recovered in the tray) asks where it stands. Only "hidden" is news: a
        // renderer starts as foreground, and a "visible" here would read as a return to it
        // (an update check, clearing the open room's notifications). A change that arrives
        // before the answer is newer, so the answer is dropped then.
        void ipcRenderer
          .invoke(VISIBILITY_QUERY_CHANNEL)
          .then((visibility: unknown) => {
            if (!heard && visibility === 'hidden') deliver(visibility);
          })
          .catch(() => undefined);
        return () => {
          subscribed = false;
          ipcRenderer.removeListener(VISIBILITY_CHANNEL, listener);
        };
      },
      // Electron advises this only after an event that lowers memory use, such as hiding.
      releaseMemory: (): void => {
        if (grantedOperations.has('lifecycle')) webFrame.clearCache();
      },
    },
    titleBar: {
      // Not a privilege: the mode this window was created with, known before negotiation.
      mode: titleBarMode,
      setOverlayColors: (colors: {
        color: string;
        symbolColor: string;
      }): void => {
        if (!grantedOperations.has('title-bar')) return;
        if (!colors || typeof colors !== 'object') return;
        const { color, symbolColor } = colors as Partial<typeof colors>;
        if (!isHexColour(color) || !isHexColour(symbolColor)) return;
        ipcRenderer.send(SET_OVERLAY_CHANNEL, {
          color,
          symbolColor,
        });
      },
      popupMenu: (at: { x: number; y: number }): void => {
        if (!grantedOperations.has('title-bar')) return;
        if (!at || typeof at !== 'object') return;
        const { x, y } = at as Partial<typeof at>;
        if (!isMenuCoordinate(x) || !isMenuCoordinate(y)) return;
        ipcRenderer.send(POPUP_MENU_CHANNEL, { x, y });
      },
      getSystemTitleBar: (): Promise<{ saved: boolean; active: boolean }> =>
        grantedOperations.has('title-bar')
          ? (ipcRenderer.invoke(GET_SYSTEM_TITLE_BAR_CHANNEL) as Promise<{
              saved: boolean;
              active: boolean;
            }>)
          : Promise.resolve({ saved: false, active: false }),
      setSystemTitleBar: (value: boolean): Promise<unknown> => {
        if (!grantedOperations.has('title-bar')) {
          return Promise.resolve(unavailableGrant());
        }
        if (typeof value !== 'boolean') {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-system-title-bar' },
          });
        }
        return ipcRenderer.invoke(
          SET_SYSTEM_TITLE_BAR_CHANNEL,
          value,
        ) as Promise<unknown>;
      },
      relaunch: (): void => {
        if (!grantedOperations.has('title-bar')) return;
        ipcRenderer.send(RELAUNCH_CHANNEL);
      },
    },
    // The "Download updates automatically" setting. Not a negotiated operation: `get`
    // reports whether this install updates itself, and main checks the sender.
    autoUpdate: {
      get: (): Promise<unknown> =>
        negotiationAccepted
          ? (ipcRenderer.invoke(GET_AUTO_UPDATE_CHANNEL) as Promise<unknown>)
          : Promise.resolve({ available: false, enabled: false }),
      set: (enabled: boolean): Promise<unknown> => {
        if (!negotiationAccepted) return Promise.resolve(unavailableGrant());
        if (typeof enabled !== 'boolean') {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-auto-update' },
          });
        }
        return ipcRenderer.invoke(
          SET_AUTO_UPDATE_CHANNEL,
          enabled,
        ) as Promise<unknown>;
      },
    },
    userPresence: {
      support: (): Promise<unknown> =>
        grantedOperations.has('user-presence')
          ? (ipcRenderer.invoke(
              USER_PRESENCE_SUPPORT_CHANNEL,
            ) as Promise<unknown>)
          : Promise.resolve({
              system: PRESENCE_NOT_SUPPORTED,
              pin: PRESENCE_NOT_SUPPORTED,
            }),
      verify: (reason: string): Promise<unknown> => {
        if (!grantedOperations.has('user-presence')) {
          return Promise.resolve(PRESENCE_NOT_SUPPORTED);
        }
        if (typeof reason !== 'string') {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'invalid-presence-reason' },
          });
        }
        return ipcRenderer.invoke(USER_PRESENCE_VERIFY_CHANNEL, {
          reason,
        }) as Promise<unknown>;
      },
      // The PIN goes to main as typed; main alone validates and hashes it.
      setPin: (pin: string): Promise<unknown> => {
        if (!grantedOperations.has('user-presence')) {
          return Promise.resolve(PRESENCE_NOT_SUPPORTED);
        }
        if (typeof pin !== 'string' || pin.length > PIN_MAX_LENGTH) {
          return Promise.resolve({
            kind: 'rejected',
            diagnostic: { code: 'pin-invalid' },
          });
        }
        return ipcRenderer.invoke(USER_PRESENCE_SET_PIN_CHANNEL, {
          pin,
        }) as Promise<unknown>;
      },
      verifyPin: (pin: string): Promise<unknown> => {
        if (!grantedOperations.has('user-presence')) {
          return Promise.resolve({ kind: 'unavailable' });
        }
        if (typeof pin !== 'string' || pin.length > PIN_MAX_LENGTH) {
          return Promise.resolve({ kind: 'invalid' });
        }
        return ipcRenderer.invoke(USER_PRESENCE_VERIFY_PIN_CHANNEL, {
          pin,
        }) as Promise<unknown>;
      },
      clearPin: (): Promise<unknown> =>
        grantedOperations.has('user-presence')
          ? (ipcRenderer.invoke(
              USER_PRESENCE_CLEAR_PIN_CHANNEL,
            ) as Promise<unknown>)
          : Promise.resolve(PRESENCE_NOT_SUPPORTED),
    },
    lockIntegration: {
      setState: (state: {
        enabled: boolean;
        locked: boolean;
        accelerator: string | null;
      }): void => {
        if (!grantedOperations.has('lock-integration')) return;
        if (!state || typeof state !== 'object') return;
        const { enabled, locked, accelerator } = state as Partial<typeof state>;
        if (typeof enabled !== 'boolean' || typeof locked !== 'boolean') return;
        if (accelerator !== null && typeof accelerator !== 'string') return;
        ipcRenderer.send(LOCK_SET_STATE_CHANNEL, {
          enabled,
          locked,
          accelerator,
        });
      },
      coverPainted: (): void => {
        if (grantedOperations.has('lock-integration')) {
          ipcRenderer.send(LOCK_COVER_PAINTED_CHANNEL);
        }
      },
      subscribeRequests(
        callback: (request: 'menu' | 'system-locked' | 'suspended') => void,
      ): () => void {
        if (!grantedOperations.has('lock-integration')) return () => undefined;
        const listener = (_event: IpcRendererEvent, request: unknown): void => {
          if (!grantedOperations.has('lock-integration')) return;
          if (
            request === 'menu' ||
            request === 'system-locked' ||
            request === 'suspended'
          ) {
            callback(request);
          }
        };
        ipcRenderer.on(LOCK_REQUEST_CHANNEL, listener);
        return () => ipcRenderer.removeListener(LOCK_REQUEST_CHANNEL, listener);
      },
    },
  },
});

function isHexColour(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOUR.test(value);
}

function isMenuCoordinate(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= 10_000
  );
}

function isNotificationDestination(
  value: unknown,
): value is ShowNotificationPayload['destination'] {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['accountId'] === 'string' &&
    typeof candidate['roomId'] === 'string' &&
    typeof candidate['eventId'] === 'string'
  );
}
