import { TestBed } from '@angular/core/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebPushSubscriptionService } from './web-push-subscription.service';

const h = vi.hoisted(() => ({ native: false, electron: false }));
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<typeof import('@capacitor/core')>()),
  Capacitor: { isNativePlatform: () => h.native, getPlatform: () => 'web' },
}));
vi.mock('./trinity-desktop-bridge', async (original) => ({
  ...(await original<typeof import('./trinity-desktop-bridge')>()),
  isElectronRenderer: () => h.electron,
}));

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function subscription(p256dh: string) {
  return {
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({
      endpoint: 'https://push.browser.example/send/1',
      keys: { p256dh, auth: 'auth' },
    }),
  };
}

/** Installs the browser's Web Push surface, which jsdom lacks. */
function browser(permission: NotificationPermission = 'granted') {
  const existing = subscription('old');
  const pushManager = {
    subscribe: vi.fn(async (_options: PushSubscriptionOptionsInit) =>
      subscription('p256dh'),
    ),
    getSubscription: vi.fn(async () => existing),
  };
  const requestPermission = vi.fn(async () => 'granted' as const);
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission, requestPermission });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve({ pushManager }) },
  });
  return { pushManager, requestPermission, existing };
}

function service(): WebPushSubscriptionService {
  TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
  return TestBed.inject(WebPushSubscriptionService);
}

describe('WebPushSubscriptionService', () => {
  afterEach(() => {
    h.native = false;
    h.electron = false;
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  describe('support', () => {
    it('is supported in a browser with a service worker and PushManager', () => {
      browser();
      expect(service().support()).toBe('supported');
    });

    it.each(['native', 'electron'] as const)(
      'is unsupported in the %s shell, whatever the web view offers',
      (host) => {
        browser();
        h[host] = true;
        expect(service().support()).toBe('unsupported');
      },
    );

    it('is unsupported in a browser without Web Push', () => {
      expect(service().support()).toBe('unsupported');
    });

    it('needs the Home Screen app in an iOS browser tab', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
      expect(service().support()).toBe('needs-install');
    });
  });

  describe('subscribe', () => {
    it('subscribes for visible pushes with the decoded VAPID key', async () => {
      const { pushManager, requestPermission } = browser();

      const result = await firstValueFrom(service().subscribe('AQID-_8'));

      expect(requestPermission).not.toHaveBeenCalled();
      const options = pushManager.subscribe.mock.calls[0][0];
      expect(options.userVisibleOnly).toBe(true);
      expect([
        ...new Uint8Array(options.applicationServerKey as ArrayBuffer),
      ]).toEqual([1, 2, 3, 251, 255]);
      expect(result).toEqual({
        endpoint: 'https://push.browser.example/send/1',
        p256dh: 'p256dh',
        auth: 'auth',
      });
    });

    it('asks for permission while it is undecided', async () => {
      const { requestPermission } = browser('default');
      await firstValueFrom(service().subscribe('AQID'));
      expect(requestPermission).toHaveBeenCalledTimes(1);
    });

    it('gives null and never subscribes when permission is refused', async () => {
      const { pushManager } = browser('denied');
      expect(await firstValueFrom(service().subscribe('AQID'))).toBeNull();
      expect(pushManager.subscribe).not.toHaveBeenCalled();
    });

    it('replaces a subscription made for another VAPID key', async () => {
      const { pushManager, existing } = browser();
      pushManager.subscribe.mockRejectedValueOnce(
        new DOMException('different key', 'InvalidStateError'),
      );

      const result = await firstValueFrom(service().subscribe('AQID'));

      expect(existing.unsubscribe).toHaveBeenCalledTimes(1);
      expect(pushManager.subscribe).toHaveBeenCalledTimes(2);
      expect(result?.p256dh).toBe('p256dh');
    });
  });

  describe('clearShownWhileVisible', () => {
    function showing() {
      const generic = { close: vi.fn() };
      const getNotifications = vi.fn(async (_filter: { tag: string }) => [
        generic,
      ]);
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { getRegistration: async () => ({ getNotifications }) },
      });
      return { generic, getNotifications };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    it('closes the generic notification at once and whenever the app is shown', async () => {
      const { generic, getNotifications } = showing();
      const lifetime = service().clearShownWhileVisible().subscribe();
      await settle();

      expect(getNotifications).toHaveBeenCalledWith({
        tag: 'trinity-web-push',
      });
      expect(generic.close).toHaveBeenCalledTimes(1);

      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(generic.close).toHaveBeenCalledTimes(2);

      lifetime.unsubscribe();
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(generic.close).toHaveBeenCalledTimes(2);
    });

    it('leaves it while the app is hidden', async () => {
      const { generic } = showing();
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      const lifetime = service().clearShownWhileVisible().subscribe();
      await settle();

      expect(generic.close).not.toHaveBeenCalled();
      lifetime.unsubscribe();
    });
  });
});
