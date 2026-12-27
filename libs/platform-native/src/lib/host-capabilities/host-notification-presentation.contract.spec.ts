import { TestBed } from '@angular/core/testing';
import { SwPush } from '@angular/service-worker';
import {
  HostCapabilitiesService,
  type HostCapabilityManifest,
  type HostNotificationPresentationOperation,
} from '@trinity/runtime/host';
import { desktopBridgeFixture } from '@trinity/testing';
import { EMPTY, firstValueFrom, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CapacitorNotificationPresentationAdapter,
  ElectronNotificationPresentationAdapter,
  WebNotificationPresentationAdapter,
} from './host-notification-presentation.adapters';

const cap = vi.hoisted(() => ({ available: true, platform: 'android' }));
const native = vi.hoisted(() => ({
  addListener: vi.fn(),
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  createChannel: vi.fn(),
  schedule: vi.fn(),
  getDeliveredNotifications: vi.fn(),
  removeDeliveredNotificationsById: vi.fn(),
  removeAllDeliveredNotifications: vi.fn(),
}));

vi.mock('@capacitor/app', () => ({ App: {} }));
vi.mock('@capacitor/browser', () => ({ Browser: {} }));
vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(),
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => cap.platform,
    isPluginAvailable: () => cap.available,
  },
}));
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: native,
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

interface Fixture {
  readonly adapter: HostNotificationPresentationOperation;
  readonly present: ReturnType<typeof vi.fn>;
}

function manifest(
  presentation: HostCapabilityManifest['operations']['notification-presentation'] = {
    kind: 'supported',
  },
): HostCapabilityManifest {
  return {
    protocolVersion: 1,
    operations: {
      'authentication-handoff': {
        kind: 'unavailable',
        reason: 'not-supported',
      },
      'deep-links': { kind: 'unavailable', reason: 'not-supported' },
      back: { kind: 'unavailable', reason: 'not-supported' },
      'file-export': { kind: 'unavailable', reason: 'not-supported' },
      'notification-presentation': presentation,
      location: { kind: 'unavailable', reason: 'not-supported' },
      badge: { kind: 'unavailable', reason: 'not-supported' },
      'secure-store': { kind: 'unavailable', reason: 'not-supported' },
      lifecycle: { kind: 'unavailable', reason: 'not-supported' },
      updates: { kind: 'unavailable', reason: 'not-supported' },
      'title-bar': { kind: 'unavailable', reason: 'not-supported' },
      'user-presence': { kind: 'unavailable', reason: 'not-supported' },
      'lock-integration': { kind: 'unavailable', reason: 'not-supported' },
      'screen-privacy': { kind: 'unavailable', reason: 'not-supported' },
    },
  };
}

function webFixture(): Fixture {
  const present = vi.fn();
  vi.stubGlobal(
    'Notification',
    class {
      static permission = 'granted';
      static requestPermission = vi.fn(async () => 'granted');
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options: NotificationOptions) {
        present(title, options);
      }
    },
  );
  TestBed.configureTestingModule({
    providers: [
      WebNotificationPresentationAdapter,
      { provide: SwPush, useValue: { notificationClicks: EMPTY } },
    ],
  });
  return {
    adapter: TestBed.inject(WebNotificationPresentationAdapter),
    present,
  };
}

function capacitorFixture(): Fixture {
  return {
    adapter: TestBed.inject(CapacitorNotificationPresentationAdapter),
    present: native.schedule,
  };
}

function electronFixture(): Fixture {
  const present = vi.fn(async () => ({ kind: 'completed' as const }));
  (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
    desktopBridgeFixture({
      capabilities: { notificationPresentation: { present } },
    });
  TestBed.configureTestingModule({
    providers: [
      ElectronNotificationPresentationAdapter,
      {
        provide: HostCapabilitiesService,
        useValue: { manifest: () => of(manifest()) },
      },
    ],
  });
  return {
    adapter: TestBed.inject(ElectronNotificationPresentationAdapter),
    present,
  };
}

describe.each([
  ['Web', webFixture],
  ['Android/iOS Capacitor', capacitorFixture],
  ['Electron', electronFixture],
] as const)('%s notification presenter contract', (_host, createFixture) => {
  beforeEach(() => {
    cap.available = true;
    cap.platform = 'android';
    native.schedule.mockReset().mockResolvedValue({ notifications: [] });
    native.createChannel.mockReset().mockResolvedValue(undefined);
    native.checkPermissions
      .mockReset()
      .mockResolvedValue({ display: 'granted' });
    native.requestPermissions
      .mockReset()
      .mockResolvedValue({ display: 'granted' });
    native.addListener.mockReset().mockResolvedValue({
      remove: vi.fn(async () => undefined),
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  it('exposes support and a cold, finite typed presentation command', async () => {
    const { adapter, present } = createFixture();
    const command = adapter.present(request);

    expect(present).not.toHaveBeenCalled();
    await expect(
      firstValueFrom(adapter.presentationSupport()),
    ).resolves.toEqual({ kind: 'supported' });
    await expect(firstValueFrom(command)).resolves.toEqual({
      kind: 'completed',
    });
    expect(present).toHaveBeenCalledOnce();
  });
});

describe('withdrawing shown notifications', () => {
  const other = { ...destination, accountId: '@other:example.org' };

  beforeEach(() => {
    cap.available = true;
    native.getDeliveredNotifications.mockReset();
    native.removeDeliveredNotificationsById.mockReset();
    native.removeAllDeliveredNotifications.mockReset();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  it("closes one account's service worker notifications, then every one", async () => {
    const mine = { data: destination, close: vi.fn() };
    const theirs = { data: other, close: vi.fn() };
    const generic = { data: undefined, close: vi.fn() };
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({
          getNotifications: async () => [mine, theirs, generic],
        }),
      },
    });
    const { adapter } = webFixture();

    await firstValueFrom(adapter.withdraw(destination.accountId));
    expect(mine.close).toHaveBeenCalledOnce();
    expect(theirs.close).not.toHaveBeenCalled();
    expect(generic.close).not.toHaveBeenCalled();

    await firstValueFrom(adapter.withdraw());
    expect(theirs.close).toHaveBeenCalledOnce();
    expect(generic.close).toHaveBeenCalledOnce();
  });

  it("closes one account's page notifications in a browser without a service worker", async () => {
    const { adapter } = webFixture();
    const closed: string[] = [];
    vi.stubGlobal(
      'Notification',
      class {
        static permission = 'granted';
        constructor(readonly title: string) {}
        close(): void {
          closed.push(this.title);
        }
      },
    );
    await firstValueFrom(adapter.present(request));
    await firstValueFrom(
      adapter.present({
        ...request,
        title: 'Other',
        tag: 'o',
        destination: other,
      }),
    );

    await firstValueFrom(adapter.withdraw(destination.accountId));
    expect(closed).toEqual([request.title]);
    await firstValueFrom(adapter.withdraw());
    expect(closed).toEqual([request.title, 'Other']);
  });

  it("removes one account's notifications on phones and leaves the rendered pushes", async () => {
    native.getDeliveredNotifications.mockResolvedValue({
      notifications: [
        { id: 1, group: `${destination.accountId} !room:example.org` },
        { id: 2, group: `${destination.accountId}.uk !room:example.org` },
        { id: 3, extra: destination },
        { id: 4, extra: other },
        { id: 5, tag: '!room:example.org' },
      ],
    });
    const { adapter } = capacitorFixture();

    await firstValueFrom(adapter.withdraw(destination.accountId));

    expect(
      native.removeDeliveredNotificationsById,
    ).toHaveBeenCalledExactlyOnceWith({ ids: [1, 3] });
    expect(native.removeAllDeliveredNotifications).not.toHaveBeenCalled();
  });

  it('removes every notification on phones when no account is named', async () => {
    const { adapter } = capacitorFixture();
    await firstValueFrom(adapter.withdraw());
    expect(native.removeAllDeliveredNotifications).toHaveBeenCalledOnce();
  });

  it('asks the desktop shell, and reports a failure without an error', async () => {
    const withdraw = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'completed' })
      .mockRejectedValueOnce(new Error('gone'));
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({
        capabilities: { notificationPresentation: { withdraw } },
      });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: HostCapabilitiesService,
          useValue: { manifest: () => of(manifest()) },
        },
      ],
    });
    const adapter = TestBed.inject(ElectronNotificationPresentationAdapter);

    await expect(
      firstValueFrom(adapter.withdraw(destination.accountId)),
    ).resolves.toEqual({ kind: 'completed' });
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(destination.accountId);
    await expect(firstValueFrom(adapter.withdraw())).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-withdrawal-failed' },
    });
  });
});

describe('unavailable native notification presenter', () => {
  afterEach(() => {
    cap.available = true;
    TestBed.resetTestingModule();
  });

  it('does not touch the plugin when explicit availability is false', async () => {
    cap.available = false;
    const adapter = TestBed.inject(CapacitorNotificationPresentationAdapter);

    await expect(
      firstValueFrom(adapter.presentationSupport()),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'not-supported' });
    await expect(firstValueFrom(adapter.present(request))).resolves.toEqual({
      kind: 'unavailable',
      reason: 'not-supported',
    });
    expect(native.schedule).not.toHaveBeenCalled();
  });
});

describe('unavailable Electron notification presenter', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  it('reflects the negotiated host support instead of attempting presentation', async () => {
    const present = vi.fn();
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture({
        capabilities: { notificationPresentation: { present } },
      });
    TestBed.configureTestingModule({
      providers: [
        ElectronNotificationPresentationAdapter,
        {
          provide: HostCapabilitiesService,
          useValue: {
            manifest: () =>
              of(
                manifest({
                  kind: 'unavailable',
                  reason: 'not-implemented',
                }),
              ),
          },
        },
      ],
    });

    await expect(
      firstValueFrom(
        TestBed.inject(
          ElectronNotificationPresentationAdapter,
        ).presentationSupport(),
      ),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'not-implemented' });
    expect(present).not.toHaveBeenCalled();
  });
});
