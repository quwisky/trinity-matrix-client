import { Injectable } from '@angular/core';
import { commonTranslator } from '@trinity/runtime/i18n';
import {
  Observable,
  defer,
  filter,
  from,
  fromEvent,
  ignoreElements,
  mergeMap,
  startWith,
  timeout,
} from 'rxjs';
import { isInstalledNativePlatform, isIosWebKit } from './mobile-os';
import { isElectronRenderer } from './trinity-desktop-bridge';

/** The parts of a browser push subscription a Matrix pusher carries. */
export interface WebPushSubscription {
  readonly endpoint: string;
  /** Base64url; the pusher's `pushkey`. */
  readonly p256dh: string;
  /** Base64url. */
  readonly auth: string;
}

/**
 * `needs-install`: iOS offers Web Push only to a web app added to the Home Screen, and this
 * is a browser tab.
 */
export type WebPushSupport = 'supported' | 'needs-install' | 'unsupported';

/** Kept in step with apps/trinity/src/push-worker.js. */
const PUSH_TAG = 'trinity-web-push';
const SETTINGS_CACHE = 'trinity-web-push';
const SETTINGS_URL = '/trinity-web-push-settings';
/** The pushkey of this browser's pushers; present exactly while Web Push is switched on. */
const PUSHKEY_STORAGE_KEY = 'trinity.web-push.pushkey';
/** The service worker registers up to 30 s after startup (main.ts). */
const WORKER_READY_MS = 35_000;

/** Browser adapter for the subscription half of Web Push. The service worker shows the pushes. */
@Injectable({ providedIn: 'root' })
export class WebPushSubscriptionService {
  private readonly translate = commonTranslator();

  support(): WebPushSupport {
    if (
      isInstalledNativePlatform() ||
      isElectronRenderer() ||
      typeof navigator === 'undefined'
    ) {
      return 'unsupported';
    }
    if (
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      'Notification' in window
    ) {
      return 'supported';
    }
    return isIosWebKit() && !isStandalone() ? 'needs-install' : 'unsupported';
  }

  permission(): NotificationPermission {
    return Notification.permission;
  }

  /**
   * This browser's subscription for `vapidPublicKey`, created when there is none. Asks for
   * notification permission while it is undecided, so call it from a user gesture then.
   * Null when permission is refused.
   */
  subscribe(vapidPublicKey: string): Observable<WebPushSubscription | null> {
    return defer(async () => {
      // First, while the gesture still counts: Safari refuses a prompt after an await.
      const permission =
        Notification.permission === 'default'
          ? await Notification.requestPermission()
          : Notification.permission;
      if (permission !== 'granted') return null;
      const { pushManager } = await this.registration();
      const options: PushSubscriptionOptionsInit = {
        userVisibleOnly: true,
        applicationServerKey: base64UrlBytes(vapidPublicKey),
      };
      const subscription = await pushManager
        .subscribe(options)
        .catch(async (error: unknown) => {
          // A subscription made for another VAPID key (a rotated one) blocks a new one.
          if (!(error instanceof DOMException)) throw error;
          if (error.name !== 'InvalidStateError') throw error;
          await (await pushManager.getSubscription())?.unsubscribe();
          return pushManager.subscribe(options);
        });
      const { endpoint, keys } = subscription.toJSON();
      if (!endpoint || !keys?.['p256dh'] || !keys['auth']) {
        throw new Error(
          'The browser returned an incomplete push subscription.',
        );
      }
      return { endpoint, p256dh: keys['p256dh'], auth: keys['auth'] };
    });
  }

  unsubscribe(): Observable<void> {
    return defer(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await (await registration?.pushManager.getSubscription())?.unsubscribe();
    });
  }

  storedPushkey(): string | null {
    try {
      return localStorage.getItem(PUSHKEY_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  storePushkey(pushkey: string | null): void {
    try {
      if (pushkey === null) localStorage.removeItem(PUSHKEY_STORAGE_KEY);
      else localStorage.setItem(PUSHKEY_STORAGE_KEY, pushkey);
    } catch {
      // Storage is blocked: Web Push then reads as off after a restart.
    }
  }

  /** Hand the worker its two strings in the current language; it cannot translate. */
  writeWorkerSettings(): Observable<void> {
    return defer(async () => {
      const settings = {
        title: this.translate('notification.newMessage'),
        // The worker fills in `{count}`.
        unread: this.translate('notification.unreadCount', {
          count: '{count}',
        }),
      };
      const cache = await caches.open(SETTINGS_CACHE);
      await cache.put(SETTINGS_URL, new Response(JSON.stringify(settings)));
    });
  }

  /**
   * Close the worker's generic notification now and each time the app comes to the front:
   * the app then shows what it stood for. Never completes.
   */
  clearShownWhileVisible(): Observable<never> {
    return fromEvent(document, 'visibilitychange').pipe(
      startWith(null),
      filter(() => document.visibilityState === 'visible'),
      mergeMap(() => closeWebPushNotification().catch(() => undefined)),
      ignoreElements(),
    );
  }

  private registration(): Promise<ServiceWorkerRegistration> {
    // Never resolves in a build without a service worker (development), hence the limit.
    return new Promise((resolve, reject) => {
      from(navigator.serviceWorker.ready)
        .pipe(timeout(WORKER_READY_MS))
        .subscribe({ next: resolve, error: reject });
    });
  }
}

/**
 * Close the worker's generic notification. Also called when the page shows its own
 * notification for a message, so a push that arrived first leaves no duplicate.
 */
export async function closeWebPushNotification(): Promise<void> {
  const registration = await navigator.serviceWorker?.getRegistration();
  const shown = await registration?.getNotifications({ tag: PUSH_TAG });
  for (const notification of shown ?? []) notification.close();
}

function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

function base64UrlBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
