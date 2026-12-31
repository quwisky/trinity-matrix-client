import { TestBed } from '@angular/core/testing';
import { SwPush } from '@angular/service-worker';
import type { HostOperationOutcome } from '@trinity/runtime/host';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CapacitorNotificationPresentationAdapter,
  PRIVATE_NOTIFICATION_CATEGORY,
  WebNotificationPresentationAdapter,
} from './host-notification-presentation.adapters';
import { SessionStorageService } from '../session-storage.service';

const cap = vi.hoisted(() => ({
  native: true,
  platform: 'android',
  notificationsAvailable: true,
}));

const localNotifications = vi.hoisted(() => ({
  addListener: vi.fn(),
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  createChannel: vi.fn(),
  schedule: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(),
  Capacitor: {
    isNativePlatform: () => cap.native,
    getPlatform: () => cap.platform,
    isPluginAvailable: () => cap.notificationsAvailable,
  },
}));
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: localNotifications,
}));

const destination = {
  accountId: '@me:example.org',
  roomId: '!room:example.org',
  eventId: '$event',
} as const;

const request = {
  title: 'Alice · General',
  body: 'Hello',
  tag: '@me:example.org !room:example.org',
  silent: false,
  destination,
} as const;

describe('CapacitorNotificationPresentationAdapter', () => {
  beforeEach(() => {
    cap.native = true;
    cap.platform = 'android';
    cap.notificationsAvailable = true;
    localNotifications.addListener.mockReset().mockResolvedValue({
      remove: vi.fn(() => Promise.resolve()),
    });
    localNotifications.checkPermissions
      .mockReset()
      .mockResolvedValue({ display: 'granted' });
    localNotifications.requestPermissions
      .mockReset()
      .mockResolvedValue({ display: 'granted' });
    localNotifications.createChannel.mockReset().mockResolvedValue(undefined);
    localNotifications.schedule
      .mockReset()
      .mockResolvedValue({ notifications: [] });
  });

  it('reports presentation unavailable when the plugin is absent', async () => {
    cap.notificationsAvailable = false;

    await expect(
      firstValueFrom(
        TestBed.inject(
          CapacitorNotificationPresentationAdapter,
        ).presentationSupport(),
      ),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'not-supported' });
    expect(localNotifications.checkPermissions).not.toHaveBeenCalled();
  });

  it('requests native permission only when it is not already granted', async () => {
    localNotifications.checkPermissions.mockResolvedValueOnce({
      display: 'prompt',
    });

    await expect(
      firstValueFrom(
        TestBed.inject(
          CapacitorNotificationPresentationAdapter,
        ).requestPermission(),
      ),
    ).resolves.toEqual({ kind: 'completed' });
    expect(localNotifications.requestPermissions).toHaveBeenCalledOnce();

    localNotifications.checkPermissions.mockResolvedValueOnce({
      display: 'denied',
    });
    localNotifications.requestPermissions.mockResolvedValueOnce({
      display: 'denied',
    });
    await expect(
      firstValueFrom(
        TestBed.inject(
          CapacitorNotificationPresentationAdapter,
        ).requestPermission(),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-denied' },
    });
  });

  it('maps rejected native permission APIs to a secret-safe typed outcome', async () => {
    localNotifications.checkPermissions.mockRejectedValueOnce(
      new Error('native permission details'),
    );
    const checkFailure = await firstValueFrom(
      TestBed.inject(
        CapacitorNotificationPresentationAdapter,
      ).requestPermission(),
    );
    expect(checkFailure).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-failed' },
    });
    expect(JSON.stringify(checkFailure)).not.toContain(
      'native permission details',
    );

    localNotifications.checkPermissions.mockResolvedValueOnce({
      display: 'prompt',
    });
    localNotifications.requestPermissions.mockRejectedValueOnce(
      new Error('native prompt details'),
    );
    const promptFailure = await firstValueFrom(
      TestBed.inject(
        CapacitorNotificationPresentationAdapter,
      ).requestPermission(),
    );
    expect(promptFailure).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-failed' },
    });
    expect(JSON.stringify(promptFailure)).not.toContain(
      'native prompt details',
    );
  });

  it('maps one typed intent into an audible local notification', async () => {
    await expect(
      firstValueFrom(
        TestBed.inject(CapacitorNotificationPresentationAdapter).present(
          request,
        ),
      ),
    ).resolves.toEqual({ kind: 'completed' });

    expect(localNotifications.schedule).toHaveBeenCalledWith({
      notifications: [
        expect.objectContaining({
          id: expect.any(Number),
          title: request.title,
          body: request.body,
          extra: destination,
          group: request.tag,
          threadIdentifier: request.tag,
          sound: 'default',
          foreground: true,
          isExactNotification: false,
        }),
      ],
    });
  });

  it('uses a no-sound Android channel for a silent intent', async () => {
    await firstValueFrom(
      TestBed.inject(CapacitorNotificationPresentationAdapter).present({
        ...request,
        silent: true,
      }),
    );

    expect(localNotifications.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'trinity-notifications-silent',
        name: 'Silent notifications',
        description: 'Message notifications without sound or vibration',
        vibration: false,
      }),
    );
    expect(localNotifications.schedule).toHaveBeenCalledWith({
      notifications: [
        expect.objectContaining({
          channelId: 'trinity-notifications-silent',
        }),
      ],
    });
  });

  it('keeps a silent iOS notification visible without adding a sound', async () => {
    cap.platform = 'ios';
    await firstValueFrom(
      TestBed.inject(CapacitorNotificationPresentationAdapter).present({
        ...request,
        silent: true,
      }),
    );

    expect(localNotifications.createChannel).not.toHaveBeenCalled();
    const notification =
      localNotifications.schedule.mock.calls[0][0].notifications[0];
    expect(notification).toMatchObject({ foreground: true });
    expect(notification).not.toHaveProperty('sound');
    expect(notification).not.toHaveProperty('channelId');
  });

  describe('notification text (App lock)', () => {
    async function scheduled(
      platform: 'ios' | 'android',
      extra: { generic?: boolean; hideOnLockScreen?: boolean },
    ): Promise<Record<string, unknown>> {
      cap.platform = platform;
      await firstValueFrom(
        TestBed.inject(CapacitorNotificationPresentationAdapter).present({
          ...request,
          title: 'Trinity Chat',
          body: 'New message',
          ...extra,
        }),
      );
      return localNotifications.schedule.mock.calls[0][0].notifications[0];
    }

    it.each(['ios', 'android'] as const)(
      'leaves the title to the OS for a generic notification on %s',
      async (platform) => {
        const notification = await scheduled(platform, { generic: true });
        expect(notification).toMatchObject({ title: '', body: 'New message' });
        expect(notification).not.toHaveProperty('actionTypeId');
      },
    );

    it('puts a lock-screen notification in the private category on iOS', async () => {
      const notification = await scheduled('ios', { hideOnLockScreen: true });
      expect(notification).toMatchObject({
        title: 'Trinity Chat',
        actionTypeId: PRIVATE_NOTIFICATION_CATEGORY,
      });
      expect(PRIVATE_NOTIFICATION_CATEGORY).toBe('trinity.message.private');
    });

    it('adds no category on Android, which already keeps it private', async () => {
      const notification = await scheduled('android', {
        hideOnLockScreen: true,
      });
      expect(notification).toMatchObject({ title: 'Trinity Chat' });
      expect(notification).not.toHaveProperty('actionTypeId');
    });

    it('changes nothing for a plain notification', async () => {
      const notification = await scheduled('ios', {});
      expect(notification).toMatchObject({ title: 'Trinity Chat' });
      expect(notification).not.toHaveProperty('actionTypeId');
    });
  });

  it('maps native channel and scheduling failures to secret-safe typed outcomes', async () => {
    localNotifications.schedule.mockRejectedValueOnce(
      new Error('native scheduling details'),
    );
    const scheduleFailure = await firstValueFrom(
      TestBed.inject(CapacitorNotificationPresentationAdapter).present(request),
    );
    expect(scheduleFailure).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-presentation-failed' },
    });
    expect(JSON.stringify(scheduleFailure)).not.toContain(
      'native scheduling details',
    );

    localNotifications.createChannel.mockRejectedValueOnce(
      new Error('native channel details'),
    );
    const channelFailure = await firstValueFrom(
      TestBed.inject(CapacitorNotificationPresentationAdapter).present({
        ...request,
        silent: true,
      }),
    );
    expect(channelFailure).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-presentation-failed' },
    });
    expect(JSON.stringify(channelFailure)).not.toContain(
      'native channel details',
    );
  });

  it('validates activation data and removes its listener on teardown', async () => {
    let activate!: (event: { notification: { extra?: unknown } }) => void;
    const remove = vi.fn(() => Promise.resolve());
    localNotifications.addListener.mockImplementationOnce(
      (_event: string, listener: typeof activate) => {
        activate = listener;
        return Promise.resolve({ remove });
      },
    );
    const values: unknown[] = [];
    const subscription = TestBed.inject(
      CapacitorNotificationPresentationAdapter,
    ).activated.subscribe((value) => values.push(value));
    await Promise.resolve();
    activate({ notification: { extra: { roomId: 42 } } });
    activate({ notification: { extra: destination } });

    expect(values).toEqual([destination]);
    subscription.unsubscribe();
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe('WebNotificationPresentationAdapter', () => {
  const requestPermission = vi.fn();
  const clicks = new Subject<{
    readonly action: string;
    readonly notification: { readonly data?: unknown };
  }>();

  beforeEach(() => {
    requestPermission.mockReset();
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted';
        static requestPermission = requestPermission;
      },
    );
    TestBed.configureTestingModule({
      providers: [
        WebNotificationPresentationAdapter,
        { provide: SwPush, useValue: { notificationClicks: clicks } },
        MockProvider(SessionStorageService, {
          accountTagged: (tag) =>
            of(
              tag === 'my-sign-in'
                ? '@me:hs'
                : tag === 'other'
                  ? '@o:hs'
                  : null,
            ),
        }),
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.unstubAllGlobals();
  });

  it('delivers through the controlling service worker with a typed destination', async () => {
    const showNotification = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        ready: Promise.resolve({ showNotification }),
      },
    });
    const adapter = TestBed.inject(WebNotificationPresentationAdapter);

    await firstValueFrom(adapter.present(request));

    expect(showNotification).toHaveBeenCalledWith(request.title, {
      body: request.body,
      tag: request.tag,
      silent: false,
      data: expect.objectContaining(destination),
    });
  });

  // Angular's service worker opens the app only for this data, and only a closed app needs it.
  it.each([
    [
      'the message',
      '$event:hs',
      'rooms/IXJvb206aHM?account=%40me%3Ahs&event=%24event%3Ahs',
    ],
    [
      'the room list for an invitation',
      'invitation !room:hs',
      'rooms?account=%40me%3Ahs',
    ],
  ])(
    'opens %s when no window is left to handle the click',
    async (_name, eventId, url) => {
      const showNotification = vi.fn();
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          controller: {},
          ready: Promise.resolve({ showNotification }),
        },
      });

      await firstValueFrom(
        TestBed.inject(WebNotificationPresentationAdapter).present({
          ...request,
          destination: { accountId: '@me:hs', roomId: '!room:hs', eventId },
        }),
      );

      expect(showNotification.mock.lastCall?.[1].data.onActionClick).toEqual({
        default: { operation: 'focusLastFocusedOrOpen', url },
      });
    },
  );

  it('closes the generic Web Push notification a push left for the message', async () => {
    const generic = { close: vi.fn() };
    const getNotifications = vi.fn(async (_filter: { tag: string }) => [
      generic,
    ]);
    const registration = { showNotification: vi.fn(), getNotifications };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
      },
    });

    await firstValueFrom(
      TestBed.inject(WebNotificationPresentationAdapter).present(request),
    );
    await new Promise((resolve) => setTimeout(resolve));

    expect(getNotifications).toHaveBeenCalledWith({ tag: 'trinity-web-push' });
    expect(generic.close).toHaveBeenCalledTimes(1);
  });

  function setPermission(value: NotificationPermission): void {
    Object.defineProperty(Notification, 'permission', {
      value,
      configurable: true,
      writable: true,
    });
  }

  it('returns a typed rejection when the permission prompt is denied', async () => {
    setPermission('default');
    requestPermission.mockImplementationOnce(async () => {
      setPermission('denied');
      return 'denied';
    });

    await expect(
      firstValueFrom(
        TestBed.inject(WebNotificationPresentationAdapter).requestPermission({
          userActivated: true,
        }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-denied' },
    });
  });

  it('returns a typed rejection when the permission prompt fails', async () => {
    setPermission('default');
    requestPermission.mockRejectedValueOnce(new Error('prompt failed'));

    await expect(
      firstValueFrom(
        TestBed.inject(WebNotificationPresentationAdapter).requestPermission({
          userActivated: true,
        }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-failed' },
    });
  });

  it('reports an undecided permission without asking outside a click', async () => {
    setPermission('default');

    await expect(
      firstValueFrom(
        TestBed.inject(WebNotificationPresentationAdapter).requestPermission({
          userActivated: false,
        }),
      ),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-undecided' },
    });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it.each(['default', 'denied'] as const)(
    'keeps a prompt that ends with %s undecided while the permission is',
    async (answer) => {
      setPermission('default');
      requestPermission.mockResolvedValueOnce(answer);

      await expect(
        firstValueFrom(
          TestBed.inject(WebNotificationPresentationAdapter).requestPermission({
            userActivated: true,
          }),
        ),
      ).resolves.toEqual({
        kind: 'rejected',
        diagnostic: { code: 'notification-permission-undecided' },
      });
    },
  );

  it('reports an undecided permission again once it is decided elsewhere', async () => {
    setPermission('default');
    const status = new EventTarget();
    vi.stubGlobal('navigator', {
      permissions: { query: vi.fn(async () => status) },
    });
    const outcomes: HostOperationOutcome[] = [];
    const subscription = TestBed.inject(WebNotificationPresentationAdapter)
      .requestPermission({ userActivated: false })
      .subscribe((outcome) => outcomes.push(outcome));
    await new Promise((resolve) => setTimeout(resolve));

    setPermission('granted');
    status.dispatchEvent(new Event('change'));
    subscription.unsubscribe();

    expect(outcomes.at(-1)).toEqual({ kind: 'completed' });
    expect(outcomes).toHaveLength(2);
  });

  it('validates and emits service-worker notification clicks', async () => {
    const adapter = TestBed.inject(WebNotificationPresentationAdapter);
    const activation = firstValueFrom(adapter.activated);
    clicks.next({ action: '', notification: { data: { roomId: 42 } } });
    clicks.next({ action: '', notification: { data: destination } });

    await expect(activation).resolves.toEqual(destination);
  });

  it('opens a Web Push click in the account its tag names, and nowhere without one', () => {
    const opened: unknown[] = [];
    const subscription = TestBed.inject(
      WebNotificationPresentationAdapter,
    ).activated.subscribe((value) => opened.push(value));
    const ids = { roomId: '!room:hs', eventId: '$event' };
    for (const pushTag of ['my-sign-in', 'gone', '@me:hs']) {
      clicks.next({
        action: '',
        notification: { data: { pushTag, ...ids } },
      });
    }
    subscription.unsubscribe();

    expect(opened).toEqual([{ accountId: '@me:hs', ...ids }]);
  });

  it('withdraws the Web Push notification of the account, or of none left here', async () => {
    const shown = ['my-sign-in', 'gone', 'other'].map((pushTag) => ({
      data: { pushTag, roomId: '!room:hs', eventId: '$event' },
      close: vi.fn(),
    }));
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: async () => ({ getNotifications: async () => shown }),
      },
    });

    await firstValueFrom(
      TestBed.inject(WebNotificationPresentationAdapter).withdraw('@me:hs'),
    );

    expect(shown.map(({ close }) => close.mock.calls.length)).toEqual([
      1, 1, 0,
    ]);
  });
});
