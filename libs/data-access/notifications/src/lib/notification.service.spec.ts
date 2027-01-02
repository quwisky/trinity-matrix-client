import { ApplicationRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ClientEvent,
  MatrixEvent,
  MatrixEventEvent,
  RoomEvent,
  SyncState,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
} from 'matrix-js-sdk/lib/crypto-api';
import { MockProvider, ngMocks } from 'ng-mocks';
import {
  BehaviorSubject,
  NEVER,
  Subject,
  Subscription,
  defer,
  lastValueFrom,
  of,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationService } from './notification.service';
import { PushService } from './push.service';
import {
  LEGACY_NOTIFICATION_SOUND_EVENT,
  NOTIFICATION_SOUND_EVENT,
} from './notification-sound.service';
import {
  LEGACY_REACTION_NOTIFICATION_EVENT,
  REACTION_NOTIFICATION_EVENT,
} from './reaction-notification-settings.service';
import type {
  NotificationDestination,
  NotificationRuntimeEvent,
} from './notification-intent';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { NOTIFICATION_VISIBILITY } from './notification-visibility.port';
import {
  NOTIFICATION_TEXT,
  type NotificationTextMode,
} from './notification-text.port';
import { provideHostCapabilities } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import {
  HOST_OPERATIONS,
  HostAuthenticationHandoffService,
  HostNotificationPresentationService,
  type HostCapabilitySupport,
  type HostOperationOutcome,
} from '@trinity/runtime/host';
import { desktopBridgeFixture } from '@trinity/testing';
import type { NotificationPresentationHealth } from './notification-health.models';

const cap = vi.hoisted(() => ({ native: false }));
vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => ({})),
  Capacitor: { isNativePlatform: () => cap.native },
}));

class MockNotification {
  static permission = 'granted';
  static requestPermission = vi.fn(async () => 'granted');
  static instances: MockNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    public title: string,
    public options?: { body?: string; tag?: string },
  ) {
    MockNotification.instances.push(this);
  }
}

/** Lets crypto answer whether an encrypted message is authentic. */
const authenticityChecked = () => new Promise((resolve) => setTimeout(resolve));

/** Crypto that finds nothing wrong with a message, unless told otherwise. */
function fakeCrypto(
  shieldColour = EventShieldColour.NONE,
  shieldReason: EventShieldReason | null = null,
  senderHasIdentity = true,
) {
  return {
    isEncryptionEnabledInRoom: vi.fn().mockResolvedValue(false),
    getEncryptionInfoForEvent: vi
      .fn()
      .mockResolvedValue({ shieldColour, shieldReason }),
    userHasCrossSigningKeys: vi.fn().mockResolvedValue(senderHasIdentity),
  };
}

/** A client shaped like the bits NotificationService reads, keyed to one account. */
function fakeClient(userId: string, soundEnabled?: boolean) {
  return {
    getUserId: () => userId,
    // The sound preference is read from the account that OWNS the notification, so it
    // lives on the per-account client rather than on the active-client stand-in.
    getAccountData: () =>
      soundEnabled === undefined
        ? undefined
        : { getContent: () => ({ enabled: soundEnabled }) },
    getPushActionsForEvent: vi.fn(() => ({ notify: true, tweaks: {} })),
    getRoom: vi.fn(() => room),
    getRooms: vi.fn((): unknown[] => []),
    getCrypto: vi.fn((): unknown => fakeCrypto()),
    getSyncState: vi.fn((): SyncState | null => SyncState.Prepared),
    getSyncStateData: vi.fn((): { fromCache?: boolean } | null => null),
    on: vi.fn(),
    off: vi.fn(),
    pushRules: undefined as unknown,
  };
}

function setup(
  opts: {
    accounts?: string[];
    active?: string;
    backgroundDelivery?: 'app' | 'push';
    /** Page visibility reported to the policy; defaults to visible. */
    hidden?: boolean;
    /** Stored "play a sound" preference; omitted means "not set" (defaults to on). */
    soundEnabled?: boolean;
    /** Pre-built per-account clients, for cases where two accounts must differ. */
    clients?: Map<string, ReturnType<typeof fakeClient>>;
    hostNotifications?: Pick<
      HostNotificationPresentationService,
      'support' | 'activated' | 'requestPermission' | 'present'
    >;
    /** App lock's effective Notification text, read for each notification. */
    textMode?: () => NotificationTextMode;
    /** The running app's name, as the host reports it. */
    appName?: string;
  } = {},
) {
  const accounts = opts.accounts ?? ['@me:hs'];
  const active = opts.active ?? accounts[0];
  const clients =
    opts.clients ??
    new Map(accounts.map((id) => [id, fakeClient(id, opts.soundEnabled)]));
  const accountIds = signal<readonly string[]>(accounts);
  const activeUserId = signal<string | null>(active);
  const timeline = { openRoomId: null as string | null };
  const page = { hidden: opts.hidden ?? false };
  // Whether the whole room list has arrived from the homeserver.
  const synced = { current: true };
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(),
      provideHostCapabilities(),
      NotificationService,
      MockProvider(PushService, {
        backgroundDeliveryFor: () => opts.backgroundDelivery ?? 'app',
      }),
      MockProvider(MatrixClientService, {
        // A session can start signed out. Notification Runtime must remain dormant
        // instead of completing, then attach when the first Account appears.
        isInitialized: active !== '',
        // Read by NotificationSoundService when no owning account is supplied.
        instance: { getAccountData: () => undefined } as never,
        accountIds: accountIds.asReadonly(),
        activeUserId: activeUserId.asReadonly(),
        clientFor: (id: string) =>
          (clients.get(id) as unknown as MatrixClient) ?? null,
        serverSynced: () => synced.current,
      }),
      {
        provide: NOTIFICATION_VISIBILITY,
        useValue: {
          snapshot: () => ({
            foreground: typeof document !== 'undefined' && document.hasFocus(),
            hidden: page.hidden,
            conversation: timeline.openRoomId
              ? {
                  accountId: activeUserId() ?? '',
                  roomId: timeline.openRoomId,
                }
              : null,
          }),
        },
      },
      ...(opts.textMode
        ? [{ provide: NOTIFICATION_TEXT, useValue: { mode: opts.textMode } }]
        : []),
      ...(opts.appName
        ? [
            MockProvider(HostAuthenticationHandoffService, {
              deviceDisplayName: () => opts.appName as string,
            }),
          ]
        : []),
      ...(opts.hostNotifications
        ? [
            {
              provide: HostNotificationPresentationService,
              useValue: opts.hostNotifications,
            },
          ]
        : []),
    ],
  });
  const service = TestBed.inject(NotificationService);
  const activations: NotificationDestination[] = [];
  const health: string[] = [];
  const healthFacts: NotificationPresentationHealth[] = [];
  const incidents: string[] = [];
  let lifetime: Subscription | null = null;
  const svc = Object.assign(service, {
    connect: (): void => {
      lifetime = service.run().subscribe((event: NotificationRuntimeEvent) => {
        if (event.kind === 'activated') {
          activations.push(event.destination);
        } else if (event.kind === 'health') {
          health.push(event.fact.code);
          healthFacts.push(event.fact);
        } else incidents.push(event.incident.code);
      });
    },
    disconnect: (): void => {
      lifetime?.unsubscribe();
      lifetime = null;
    },
  });
  return {
    svc,
    client: clients.get(active)!,
    clients,
    // The writable account-id signal, so tests can add/remove accounts after
    // connect() and flush the reconcile effect via ApplicationRef.tick().
    accountIds,
    timeline,
    page,
    synced,
    activations,
    health,
    healthFacts,
    incidents,
  };
}

/**
 * Fake of the Electron preload `trinityDesktop` bridge. `emitClick` invokes the
 * handler the service registered via `onNotificationClick`, simulating a click
 * forwarded by the main process.
 */
function desktopBridge() {
  let clickHandler:
    | ((destination: {
        accountId: string;
        roomId: string;
        eventId: string;
      }) => void)
    | undefined;
  const unsubscribe = vi.fn();
  const present = vi.fn(async () => ({ kind: 'completed' as const }));
  const subscribeClicks = vi.fn(
    (
      cb: (destination: {
        accountId: string;
        roomId: string;
        eventId: string;
      }) => void,
    ) => {
      clickHandler = cb;
      return unsubscribe;
    },
  );
  const bridge = desktopBridgeFixture({
    platform: 'darwin',
    negotiate: vi.fn(async () => ({
      kind: 'accepted',
      protocolVersion: 1,
      operations: Object.fromEntries(
        HOST_OPERATIONS.map((operation) => [operation, { kind: 'supported' }]),
      ),
    })),
    capabilities: {
      notificationPresentation: { present, subscribeClicks },
    },
  });
  return {
    bridge,
    unsubscribe,
    emitClick: (roomId: string, accountId = '@me:hs'): void =>
      clickHandler?.({ accountId, roomId, eventId: '$event' }),
  };
}

async function settleDesktopNegotiation(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function event(
  opts: {
    sender?: string;
    body?: string;
    id?: string;
    /** Encrypted, with cleartext not yet available (ciphertext timeline emit). */
    encrypted?: boolean;
    /** Encrypted but already decrypted (clear content present). */
    decrypted?: boolean;
    /** Encrypted and decryption permanently failed. */
    failure?: boolean;
    /** An edit attached to the message: its sender and the text it would show. */
    editedBy?: { sender: string; body: string; encrypted?: boolean };
    /** The server's `unsigned.age` in ms; omitted means the server sent none. */
    age?: number;
  } = {},
) {
  const isEncrypted = !!(opts.encrypted || opts.decrypted || opts.failure);
  const hasClear = !!opts.decrypted;
  const own = { body: opts.body ?? 'hello there' };
  const edit = opts.editedBy && {
    getSender: () => opts.editedBy?.sender,
    getType: () => 'm.room.message',
    getRelation: () => ({
      rel_type: 'm.replace',
      event_id: opts.id ?? '$event',
    }),
    getContent: () => ({ 'm.new_content': { body: opts.editedBy?.body } }),
    getOriginalContent: () => ({
      'm.new_content': { body: opts.editedBy?.body },
    }),
    isEncrypted: () => opts.editedBy?.encrypted ?? false,
    getClearContent: () => (opts.editedBy?.encrypted ? {} : null),
  };
  return {
    getId: () => opts.id ?? '$event',
    getRoomId: () => '!r:hs',
    getSender: () => opts.sender ?? '@alice:hs',
    sender: { name: 'Alice' },
    getType: () => 'm.room.message',
    // As the SDK does: an attached edit's m.new_content, checked or not.
    getContent: () => (edit ? edit.getContent()['m.new_content'] : own),
    getOriginalContent: () => own,
    isRedacted: () => false,
    replacingEvent: () => edit ?? null,
    isRelation: () => false,
    isEncrypted: () => isEncrypted,
    getClearContent: () =>
      hasClear ? { body: opts.body ?? 'hello there' } : null,
    isDecryptionFailure: () => !!opts.failure,
    getAge: () => opts.age,
  };
}
const room = {
  roomId: '!r:hs',
  name: 'General',
  getMyMembership: () => 'join',
  hasEncryptionStateEvent: () => false,
};
const live = { liveEvent: true };

/**
 * A fake client whose account data is a mutable store keyed by event type. Its `on`/`off`
 * keep a real listener set, so `emit` reaches only the handlers still bound.
 */
function accountDataClient(userId: string, stored: Record<string, unknown>) {
  const listeners = new Map<string, Set<() => void>>();
  return {
    ...fakeClient(userId),
    getAccountData: vi.fn((type: string) =>
      type in stored ? { getContent: () => stored[type] } : undefined,
    ),
    setAccountData: vi.fn(async (type: string, content: unknown) => {
      stored[type] = content;
      return {};
    }),
    on: vi.fn((type: string, handler: () => void) => {
      const bound = listeners.get(type) ?? new Set<() => void>();
      bound.add(handler);
      listeners.set(type, bound);
    }),
    off: vi.fn((type: string, handler: () => void) => {
      listeners.get(type)?.delete(handler);
    }),
    emit: (type: string): void => {
      for (const handler of listeners.get(type) ?? []) handler();
    },
  };
}

/** Grab the handler registered for `event` via client.on. */
function handlerFor(
  client: { on: { mock: { calls: unknown[][] } } },
  event: ClientEvent,
) {
  const call = client.on.mock.calls.find((c) => c[0] === event);
  return call?.[1] as () => void;
}

/** Grab the RoomEvent.Timeline handler registered via client.on. */
function timelineHandler(client: { on: { mock: { calls: unknown[][] } } }) {
  const call = client.on.mock.calls.find((c) => c[0] === RoomEvent.Timeline);
  return call?.[1] as (...args: unknown[]) => void;
}

/** Grab the MatrixEventEvent.Decrypted handler registered via client.on. */
function decryptedHandler(client: { on: { mock: { calls: unknown[][] } } }) {
  const call = client.on.mock.calls.find(
    (c) => c[0] === MatrixEventEvent.Decrypted,
  );
  return call?.[1] as (...args: unknown[]) => void;
}

/** Grab the ClientEvent.Sync handler registered via client.on. */
function syncHandler(client: { on: { mock: { calls: unknown[][] } } }) {
  const call = client.on.mock.calls.find((c) => c[0] === ClientEvent.Sync);
  return call?.[1] as (
    state: SyncState,
    prev?: SyncState | null,
    data?: { fromCache?: boolean },
  ) => void;
}

/** The event types bound via client.on, in order. */
function boundEvents(client: { on: { mock: { calls: unknown[][] } } }) {
  return client.on.mock.calls.map(([type]) => type);
}

describe('NotificationService', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    cap.native = false;
    MockNotification.permission = 'granted';
    MockNotification.instances = [];
    MockNotification.requestPermission.mockClear();
    vi.stubGlobal('Notification', MockNotification);
    vi.spyOn(document, 'hasFocus').mockReturnValue(false); // window unfocused
  });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for permission from the click, then attaches a timeline listener', async () => {
    MockNotification.permission = 'default';
    const { svc, client, healthFacts } = setup();

    svc.connect();
    expect(MockNotification.requestPermission).not.toHaveBeenCalled();
    const { context, generation } = healthFacts.at(-1)!;
    svc.recoverPresentation(context, generation).subscribe();

    // Synchronously, while the click still counts.
    expect(MockNotification.requestPermission).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(client.on).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      ),
    );
  });

  it('notifies on a live message from someone else while unfocused', () => {
    const { svc, client } = setup();
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances).toHaveLength(1);
    expect(MockNotification.instances[0].title).toBe('Alice · General');
    expect(MockNotification.instances[0].options).toMatchObject({
      body: 'hello there',
      tag: '@me:hs !r:hs',
    });
  });

  it("previews what a message's sender wrote, not someone else's edit of it", () => {
    const { svc, client } = setup();
    svc.connect();

    timelineHandler(client)(
      event({ editedBy: { sender: '@m:hs', body: 'forged' } }),
      room,
      false,
      false,
      live,
    );

    expect(MockNotification.instances[0].options).toMatchObject({
      body: 'hello there',
    });
  });

  describe('notification text (App lock)', () => {
    it('shows only “New message” while App lock hides notification text', () => {
      const { svc, client } = setup({ textMode: () => 'always-hide' });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
      expect(MockNotification.instances[0].title).toBe('Trinity Chat');
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'New message',
        tag: '@me:hs !r:hs',
      });
      const shown = JSON.stringify(MockNotification.instances[0]);
      expect(shown.includes('hello there')).toBe(false);
      expect(shown.includes('Alice')).toBe(false);
      expect(shown.includes('General')).toBe(false);
    });

    it('names the running app in a hidden notification', () => {
      const { svc, client } = setup({
        textMode: () => 'always-hide',
        appName: 'Trinity Chat Next',
      });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances[0].title).toBe('Trinity Chat Next');
    });

    it('reads the choice for each notification', () => {
      let mode: NotificationTextMode = 'always-hide';
      const { svc, client } = setup({ textMode: () => mode });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);
      mode = 'show';
      timelineHandler(client)(
        event({ id: '$second' }),
        room,
        false,
        false,
        live,
      );

      expect(MockNotification.instances.map((n) => n.title)).toEqual([
        'Trinity Chat',
        'Alice · General',
      ]);
    });
  });

  describe('once push owns the background', () => {
    it('leaves a hidden-page message to the native push renderer', () => {
      const { svc, client } = setup({
        backgroundDelivery: 'push',
        hidden: true,
      });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('still notifies while the page is visible but unfocused', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const { svc, client } = setup({
        backgroundDelivery: 'push',
        hidden: false,
      });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
    });

    // Both hosts that run hidden with push: Android, and an iPhone during a call.
    it.each([
      ['notifies a mention the server could not read', false, 1],
      ['leaves a message the server did push to push', true, 0],
    ])(
      '%s in an encrypted room',
      async (_name, notifiesAsArrived, notifications) => {
        const { svc, client } = setup({
          backgroundDelivery: 'push',
          hidden: true,
        });
        client.getPushActionsForEvent = vi.fn(
          (_event?: unknown, decrypted?: boolean) => ({
            notify: decrypted === true || notifiesAsArrived,
            tweaks: {},
          }),
        );
        svc.connect();

        timelineHandler(client)(
          event({ encrypted: true }),
          room,
          false,
          false,
          live,
        );
        decryptedHandler(client)(event({ decrypted: true }));
        await authenticityChecked();

        expect(MockNotification.instances).toHaveLength(notifications);
      },
    );

    it.each([
      ['hidden, for push, is not repeated once the page is back', true, 0],
      ['on screen is still notified once the page is hidden', false, 1],
    ])(
      'an encrypted message that arrived %s',
      async (_name, hiddenAtArrival, notifications) => {
        const { svc, client, page } = setup({
          backgroundDelivery: 'push',
          hidden: hiddenAtArrival,
        });
        svc.connect();

        timelineHandler(client)(
          event({ encrypted: true }),
          room,
          false,
          false,
          live,
        );
        page.hidden = !hiddenAtArrival;
        decryptedHandler(client)(event({ decrypted: true }));
        await authenticityChecked();

        expect(MockNotification.instances).toHaveLength(notifications);
      },
    );

    it('keeps notifying while hidden when push is not registered', () => {
      const { svc, client } = setup({
        backgroundDelivery: 'app',
        hidden: true,
      });
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
    });
  });

  describe('messages from while the app was away on a phone', () => {
    const SECOND = 1_000;

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function returned(backgroundDelivery: 'app' | 'push' = 'push') {
      const run = setup({ backgroundDelivery });
      run.svc.connect();
      vi.advanceTimersByTime(60 * SECOND);
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(SECOND);
      return {
        ...run,
        sync: () =>
          syncHandler(run.client)(SyncState.Syncing, SyncState.Syncing),
        deliver: (over: Parameters<typeof event>[0]): void =>
          timelineHandler(run.client)(event(over), room, false, false, live),
      };
    }

    it('are not notified again, encrypted or not', () => {
      const { client, sync, deliver } = returned();

      deliver({ id: '$plain', age: 30 * SECOND });
      deliver({ id: '$secret', age: 30 * SECOND, encrypted: true });
      sync();
      decryptedHandler(client)(event({ id: '$secret', decrypted: true }));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('are notified when push does not deliver for the account', () => {
      const { deliver } = returned('app');

      deliver({ age: 30 * SECOND });

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('do not silence one sent after the return, or in a later batch', () => {
      const { sync, deliver } = returned();

      deliver({ id: '$after', age: 0 });
      expect(MockNotification.instances).toHaveLength(1);

      sync();
      deliver({ id: '$slow-federated', age: 30 * SECOND });
      expect(MockNotification.instances).toHaveLength(2);
    });

    it('notify a mention the server could not read, so raised no push for', async () => {
      const { client, deliver } = returned();
      // The rules match the mention only once the decrypted text is scored.
      client.getPushActionsForEvent = vi.fn(
        (_event?: unknown, decrypted?: boolean) => ({
          notify: decrypted === true,
          tweaks: {},
        }),
      );

      deliver({ age: 30 * SECOND, encrypted: true });
      decryptedHandler(client)(event({ decrypted: true }));
      await vi.advanceTimersByTimeAsync(0);

      expect(MockNotification.instances).toHaveLength(1);
    });
  });

  it('ignores initial-sync history before notifying on the first ready event', () => {
    const { svc, client } = setup();
    client.getSyncState.mockReturnValue(null);
    svc.connect();

    timelineHandler(client)(
      event({ id: '$history' }),
      room,
      false,
      false,
      live,
    );
    expect(MockNotification.instances).toHaveLength(0);

    client.getSyncState.mockReturnValue(SyncState.Error);
    timelineHandler(client)(
      event({ id: '$history-after-error' }),
      room,
      false,
      false,
      live,
    );
    expect(MockNotification.instances).toHaveLength(0);

    client.getSyncState.mockReturnValue(SyncState.Reconnecting);
    timelineHandler(client)(
      event({ id: '$history-while-reconnecting' }),
      room,
      false,
      false,
      live,
    );
    expect(MockNotification.instances).toHaveLength(0);

    syncHandler(client)(SyncState.Prepared);
    timelineHandler(client)(
      event({ id: '$after-ready' }),
      room,
      false,
      false,
      live,
    );

    expect(MockNotification.instances).toHaveLength(1);
  });

  describe('catch-up after the app opens', () => {
    const fromCache = { fromCache: true };

    it('notifies nothing from the cached replay or the catch-up batch', () => {
      const { svc, client } = setup();
      client.getSyncState.mockReturnValue(null);
      svc.connect();

      syncHandler(client)(SyncState.Prepared, null, fromCache);
      timelineHandler(client)(
        event({ id: '$catchup' }),
        room,
        false,
        false,
        live,
      );
      expect(MockNotification.instances).toHaveLength(0);

      syncHandler(client)(SyncState.Prepared, null, {});
      syncHandler(client)(SyncState.Syncing, SyncState.Prepared);
      timelineHandler(client)(event({ id: '$new' }), room, false, false, live);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('does not notify an encrypted catch-up event once it decrypts', () => {
      const { svc, client } = setup();
      client.getSyncState.mockReturnValue(null);
      svc.connect();

      syncHandler(client)(SyncState.Prepared, null, fromCache);
      timelineHandler(client)(
        event({ id: '$catchup', encrypted: true }),
        room,
        false,
        false,
        live,
      );
      decryptedHandler(client)(event({ id: '$catchup', decrypted: true }));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('does not open the gate when attaching during the cached replay', () => {
      const { svc, client } = setup();
      client.getSyncState.mockReturnValue(SyncState.Prepared);
      client.getSyncStateData.mockReturnValue(fromCache);
      svc.connect();

      timelineHandler(client)(
        event({ id: '$catchup' }),
        room,
        false,
        false,
        live,
      );

      expect(MockNotification.instances).toHaveLength(0);
    });
  });

  describe('old messages after an interrupted sync', () => {
    const SECOND = 1_000;
    const MINUTE = 60 * SECOND;

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    function connected() {
      const { svc, client } = setup();
      svc.connect();
      return {
        client,
        sync: syncHandler(client),
        deliver: (id: string, age?: number, encrypted = false): void =>
          timelineHandler(client)(
            event({ id, age, encrypted }),
            room,
            false,
            false,
            live,
          ),
      };
    }

    it('keeps only the recent messages when a dead socket fails on waking', () => {
      const { sync, deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      sync(SyncState.Reconnecting, SyncState.Syncing);
      sync(SyncState.Error, SyncState.Reconnecting);
      sync(SyncState.Catchup, SyncState.Error);
      deliver('$old', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(0);
      deliver('$recent', 30 * SECOND);
      expect(MockNotification.instances).toHaveLength(1);

      sync(SyncState.Syncing, SyncState.Catchup);
      deliver('$next-batch', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);

      sync(SyncState.Syncing, SyncState.Syncing);
      deliver('$after-the-batch', 5 * MINUTE);
      expect(MockNotification.instances).toHaveLength(2);
    });

    it('treats a long silence with no state change as a wake', () => {
      const { deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      deliver('$old', 10 * MINUTE);

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('covers the catch-up batch when a poll held through the sleep answers empty', () => {
      const { sync, deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      sync(SyncState.Syncing, SyncState.Syncing);
      vi.advanceTimersByTime(SECOND);
      deliver('$old', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(0);

      sync(SyncState.Syncing, SyncState.Syncing);
      deliver('$slow-federated', 5 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('covers the catch-up batch when the first sync was held through a sleep', () => {
      const { svc, client } = setup();
      client.getSyncState.mockReturnValue(null);
      svc.connect();
      const sync = syncHandler(client);
      const deliver = (id: string, age: number): void =>
        timelineHandler(client)(event({ id, age }), room, false, false, live);

      vi.advanceTimersByTime(10 * MINUTE);
      sync(SyncState.Prepared, null, {});
      sync(SyncState.Syncing, SyncState.Prepared);
      deliver('$old', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(0);

      sync(SyncState.Syncing, SyncState.Syncing);
      deliver('$slow-federated', 5 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('still notifies a slow federated message during normal sync', () => {
      const { sync, deliver } = connected();

      vi.advanceTimersByTime(30 * SECOND);
      sync(SyncState.Syncing, SyncState.Syncing);
      vi.advanceTimersByTime(30 * SECOND);
      deliver('$slow-federated', 5 * MINUTE);

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('still notifies across a short network drop', () => {
      const { sync, deliver } = connected();

      sync(SyncState.Reconnecting, SyncState.Syncing);
      vi.advanceTimersByTime(30 * SECOND);
      deliver('$during-the-drop', 20 * SECOND);
      deliver('$slow-federated', 5 * MINUTE);

      expect(MockNotification.instances).toHaveLength(2);
    });

    it('judges an encrypted message by the batch it came in, not by its decryption', async () => {
      const { client, sync, deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      deliver('$old', 10 * MINUTE, true);
      deliver('$recent', 30 * SECOND, true);
      sync(SyncState.Syncing, SyncState.Syncing);
      vi.advanceTimersByTime(SECOND);
      sync(SyncState.Syncing, SyncState.Syncing);

      decryptedHandler(client)(
        event({ id: '$old', decrypted: true, age: 10 * MINUTE }),
      );
      expect(MockNotification.instances).toHaveLength(0);
      decryptedHandler(client)(
        event({ id: '$recent', decrypted: true, age: 30 * SECOND }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('notifies when the server sent no age', () => {
      const { deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      deliver('$unknown');

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('allows a message of exactly two minutes and skips an older one', () => {
      const { deliver } = connected();

      vi.advanceTimersByTime(10 * MINUTE);
      deliver('$older', 2 * MINUTE + 1);
      expect(MockNotification.instances).toHaveLength(0);
      deliver('$at-the-limit', 2 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('needs more than two minutes of silence to call it an interruption', () => {
      const { deliver } = connected();

      vi.advanceTimersByTime(2 * MINUTE);
      deliver('$at-the-limit', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);

      vi.advanceTimersByTime(1);
      deliver('$past-the-limit', 10 * MINUTE);
      expect(MockNotification.instances).toHaveLength(1);
    });

    it('tracks the interruption per account', () => {
      const { svc, clients } = setup({ accounts: ['@a:hs', '@b:hs'] });
      svc.connect();
      const [a, b] = ['@a:hs', '@b:hs'].map((id) => clients.get(id)!);

      for (let minute = 0; minute < 10; minute++) {
        vi.advanceTimersByTime(MINUTE);
        syncHandler(b)(SyncState.Syncing, SyncState.Syncing);
      }
      for (const client of [a, b]) {
        timelineHandler(client)(
          event({ id: '$old', age: 10 * MINUTE }),
          room,
          false,
          false,
          live,
        );
      }

      expect(MockNotification.instances).toHaveLength(1);
    });
  });

  it('is audible by default — sound is on unless the account says otherwise', () => {
    const { svc, client } = setup();
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances[0].options).toMatchObject({
      silent: false,
    });
  });

  it('marks the notification silent once the preference is off', () => {
    const { svc, client } = setup({ soundEnabled: false });
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances[0].options).toMatchObject({
      silent: true,
    });
  });

  it('uses the BACKGROUND account’s sound preference, not the active one', () => {
    // Trinity notifies for accounts that are not in the foreground. Reading the active
    // account's preference applied one account's choice to another's messages — chiming on
    // an account the user silenced. Two accounts with opposite settings is the only shape
    // that can catch it.
    const accounts = ['@me:hs', '@other:hs'];
    const clients = new Map([
      ['@me:hs', fakeClient('@me:hs', true)], // active: sound ON
      ['@other:hs', fakeClient('@other:hs', false)], // background: silenced
    ]);
    const { svc } = setup({ accounts, active: '@me:hs', clients });
    svc.connect();

    timelineHandler(clients.get('@other:hs')!)(
      event(),
      room,
      false,
      false,
      live,
    );

    expect(MockNotification.instances[0].options).toMatchObject({
      silent: true,
    });
  });

  it('ignores the user’s own messages', () => {
    const { svc, client } = setup();
    svc.connect();

    timelineHandler(client)(
      event({ sender: '@me:hs' }),
      room,
      false,
      false,
      live,
    );

    expect(MockNotification.instances).toHaveLength(0);
  });

  it('stays quiet when focused on the room the message is in', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { svc, client, timeline } = setup();
    ngMocks.stubMember(timeline, 'openRoomId', '!r:hs'); // the user is viewing this very room
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances).toHaveLength(0);
  });

  it('notifies for the open room when the window is unfocused (not actually looking)', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false); // window unfocused…
    const { svc, client, timeline } = setup();
    ngMocks.stubMember(timeline, 'openRoomId', '!r:hs'); // …even though this very room is "open"
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances).toHaveLength(1);
  });

  it('notifies for a message to a different (not open) room even while focused', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { svc, client, timeline } = setup();
    ngMocks.stubMember(timeline, 'openRoomId', '!other:hs'); // user is looking at a different room
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances).toHaveLength(1);
  });

  it('respects push rules (no notify when the event should not notify)', () => {
    const { svc, client } = setup();
    client.getPushActionsForEvent.mockReturnValue({
      notify: false,
      tweaks: {},
    });
    svc.connect();

    timelineHandler(client)(event(), room, false, false, live);

    expect(MockNotification.instances).toHaveLength(0);
  });

  it('ignores backfilled (non-live) events', () => {
    const { svc, client } = setup();
    svc.connect();

    timelineHandler(client)(event(), room, false, false, { liveEvent: false });

    expect(MockNotification.instances).toHaveLength(0);
  });

  it('does not attach delivery listeners without granted permission', () => {
    MockNotification.permission = 'denied';
    const { svc, client, health } = setup();
    svc.connect();

    // Only the permission-independent retired account-data copy is bound.
    expect(boundEvents(client)).toEqual([ClientEvent.AccountData]);
    expect(MockNotification.instances).toHaveLength(0);
    expect(health.at(-1)).toBe('notification-presentation-disabled');
  });

  it('does not track a synchronous warning consumer as an account dependency', () => {
    MockNotification.permission = 'denied';
    const { svc } = setup();
    const runtimeHealth = signal<readonly string[]>([]);
    const lifetime = svc.run().subscribe((event) => {
      if (event.kind !== 'health') return;
      const current = runtimeHealth();
      runtimeHealth.set([...current, event.fact.code]);
    });

    const appRef = TestBed.inject(ApplicationRef);
    expect(() => appRef.tick()).not.toThrow();
    const afterInitialReconciliation = runtimeHealth();
    expect(afterInitialReconciliation).toContain(
      'notification-presentation-disabled',
    );

    runtimeHealth.set([...afterInitialReconciliation, 'unrelated-health']);
    expect(() => appRef.tick()).not.toThrow();
    expect(runtimeHealth()).toEqual([
      ...afterInitialReconciliation,
      'unrelated-health',
    ]);
    lifetime.unsubscribe();
  });

  it('delivers through the same presenter contract on native mobile', () => {
    cap.native = true;
    const present = vi.fn(() => of({ kind: 'completed' as const }));
    const { svc, client } = setup({
      hostNotifications: {
        support: () => of({ kind: 'supported' as const }),
        activated: NEVER,
        requestPermission: () => of({ kind: 'completed' as const }),
        present,
      },
    });

    svc.connect();
    timelineHandler(client)(event(), room, false, false, live);

    expect(present).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: {
          accountId: '@me:hs',
          roomId: '!r:hs',
          eventId: '$event',
        },
      }),
    );
  });

  it('emits the exact typed destination when a notification is clicked', () => {
    const { svc, client, activations } = setup();
    svc.connect();
    timelineHandler(client)(event(), room, false, false, live);

    MockNotification.instances[0].onclick?.();

    expect(activations).toEqual([
      {
        accountId: '@me:hs',
        roomId: '!r:hs',
        eventId: '$event',
      },
    ]);
  });

  it('swallows errors so a notification failure cannot disrupt sync', () => {
    const { svc, client } = setup();
    client.getPushActionsForEvent.mockImplementation(() => {
      throw new Error('boom');
    });
    svc.connect();
    const handler = timelineHandler(client);

    expect(() => handler(event(), room, false, false, live)).not.toThrow();
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('disconnect detaches every listener', () => {
    const { svc, client } = setup();
    svc.connect();

    svc.disconnect();

    expect(client.off).toHaveBeenCalledWith(
      ClientEvent.Sync,
      expect.any(Function),
    );
    expect(client.off).toHaveBeenCalledWith(
      RoomEvent.Timeline,
      expect.any(Function),
    );
    expect(client.off).toHaveBeenCalledWith(
      MatrixEventEvent.Decrypted,
      expect.any(Function),
    );
  });

  it('cancels pending support negotiation so a late result cannot reconnect', () => {
    const support = new Subject<HostCapabilitySupport>();
    const requestPermission = vi.fn(() => of({ kind: 'completed' } as const));
    const { svc, client } = setup({
      hostNotifications: {
        support: () => support,
        activated: NEVER,
        requestPermission,
        present: () => of({ kind: 'completed' } as const),
      },
    });

    svc.connect();
    // Only the permission-independent retired account-data copy is bound.
    expect(boundEvents(client)).toEqual([ClientEvent.AccountData]);
    svc.disconnect();
    support.next({ kind: 'supported' });

    expect(support.observed).toBe(false);
    expect(boundEvents(client)).toEqual([ClientEvent.AccountData]);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('reports released activation ownership and reattaches it through exact recovery', async () => {
    const firstOwner = new Subject<NotificationDestination>();
    const retainedOwner = new Subject<NotificationDestination>();
    let ownerAttempt = 0;
    const support = vi.fn(() => of({ kind: 'supported' as const }));
    const hostNotifications = {
      support,
      activated: defer(() => {
        ownerAttempt += 1;
        return ownerAttempt === 1 ? firstOwner : retainedOwner;
      }),
      requestPermission: () => of({ kind: 'completed' as const }),
      present: () => of({ kind: 'completed' as const }),
    };
    const { svc, client, health, healthFacts } = setup({
      hostNotifications,
    });

    svc.connect();
    firstOwner.complete();

    expect(health.at(-1)).toBe('notification-activation-ownership-released');
    expect(client.off).toHaveBeenCalledWith(
      RoomEvent.Timeline,
      expect.any(Function),
    );
    const released = healthFacts.at(-1)!;

    await expect(
      lastValueFrom(
        svc.recoverPresentation(released.context, released.generation),
      ),
    ).resolves.toEqual({ kind: 'success' });
    expect(support).toHaveBeenCalledTimes(2);
    expect(health.at(-1)).toBe('notification-presentation-ready');
    // The account-data copy stays bound across the release; delivery binds Sync +
    // Timeline + Decrypted on each of the two attaches.
    expect(client.on).toHaveBeenCalledTimes(9);
  });

  it('reports disabled permission without attaching or ending the session', () => {
    const { svc, client, health } = setup({
      hostNotifications: {
        support: () => of({ kind: 'supported' as const }),
        activated: NEVER,
        requestPermission: () =>
          of({
            kind: 'rejected' as const,
            diagnostic: { code: 'notification-permission-denied' },
          }),
        present: () => of({ kind: 'completed' as const }),
      },
    });

    svc.connect();

    expect(health.at(-1)).toBe('notification-presentation-disabled');
    // Only the permission-independent retired account-data copy is bound.
    expect(boundEvents(client)).toEqual([ClientEvent.AccountData]);
  });

  it('offers an undecided permission as a recovery that asks from the click', async () => {
    let answer: HostOperationOutcome = {
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-undecided' },
    };
    const requestPermission = vi.fn(() => of(answer));
    const { svc, client, health, healthFacts } = setup({
      hostNotifications: {
        support: () => of({ kind: 'supported' as const }),
        activated: NEVER,
        requestPermission,
        present: () => of({ kind: 'completed' as const }),
      },
    });

    svc.connect();

    expect(requestPermission).toHaveBeenLastCalledWith({
      userActivated: false,
    });
    const undecided = healthFacts.at(-1)!;
    expect(undecided).toMatchObject({
      condition: 'degraded',
      code: 'notification-permission-undecided',
    });

    answer = { kind: 'completed' };
    await expect(
      lastValueFrom(
        svc.recoverPresentation(undecided.context, undecided.generation),
      ),
    ).resolves.toEqual({ kind: 'success' });
    expect(requestPermission).toHaveBeenLastCalledWith({ userActivated: true });
    expect(health.at(-1)).toBe('notification-presentation-ready');
    expect(boundEvents(client)).toContain(RoomEvent.Timeline);
  });

  it('starts delivering when an undecided permission is granted elsewhere', () => {
    const outcomes = new BehaviorSubject<HostOperationOutcome>({
      kind: 'rejected',
      diagnostic: { code: 'notification-permission-undecided' },
    });
    const { svc, client, health } = setup({
      hostNotifications: {
        support: () => of({ kind: 'supported' as const }),
        activated: NEVER,
        requestPermission: () => outcomes,
        present: () => of({ kind: 'completed' as const }),
      },
    });
    svc.connect();

    outcomes.next({ kind: 'completed' });

    expect(health.at(-1)).toBe('notification-presentation-ready');
    expect(boundEvents(client)).toContain(RoomEvent.Timeline);
  });

  it('waits for the answer to a prompt the person opened', () => {
    vi.useFakeTimers();
    try {
      const prompt = new Subject<HostOperationOutcome>();
      const { svc, health, healthFacts } = setup({
        hostNotifications: {
          support: () => of({ kind: 'supported' as const }),
          activated: NEVER,
          requestPermission: ({ userActivated }) =>
            userActivated
              ? prompt
              : of({
                  kind: 'rejected' as const,
                  diagnostic: { code: 'notification-permission-undecided' },
                }),
          present: () => of({ kind: 'completed' as const }),
        },
      });
      svc.connect();
      const undecided = healthFacts.at(-1)!;
      svc
        .recoverPresentation(undecided.context, undecided.generation)
        .subscribe();

      vi.advanceTimersByTime(60_000);
      expect(health.at(-1)).toBe('notification-permission-undecided');
      expect(healthFacts.at(-1)?.condition).toBe('waiting-for-precondition');

      prompt.next({ kind: 'completed' });
      expect(health.at(-1)).toBe('notification-presentation-ready');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a presenter rejection as an incident while keeping activation delivery alive', () => {
    const activated = new Subject<NotificationDestination>();
    const { svc, client, incidents, activations } = setup({
      hostNotifications: {
        support: () => of({ kind: 'supported' as const }),
        activated,
        requestPermission: () => of({ kind: 'completed' as const }),
        present: () =>
          of({
            kind: 'rejected' as const,
            diagnostic: { code: 'native-failure' },
          }),
      },
    });
    svc.connect();
    timelineHandler(client)(event(), room, false, false, live);
    activated.next({
      accountId: '@me:hs',
      roomId: '!r:hs',
      eventId: '$event',
    });

    expect(incidents).toEqual(['notification-presentation-failed']);
    expect(activations).toEqual([
      {
        accountId: '@me:hs',
        roomId: '!r:hs',
        eventId: '$event',
      },
    ]);
  });

  describe('E2EE (decryption-aware)', () => {
    it('attaches a decrypted listener too', () => {
      const { svc, client } = setup();
      svc.connect();

      expect(client.on).toHaveBeenCalledWith(
        MatrixEventEvent.Decrypted,
        expect.any(Function),
      );
    });

    it('does not notify on the ciphertext timeline emit, only on decrypt', async () => {
      const { svc, client } = setup();
      svc.connect();
      const enc = event({ id: '$e1', encrypted: true });

      // Ciphertext arrives live — must NOT notify yet.
      timelineHandler(client)(enc, room, false, false, live);
      expect(MockNotification.instances).toHaveLength(0);

      // Now it decrypts — notify, recalculating push rules on the cleartext.
      decryptedHandler(client)(event({ id: '$e1', decrypted: true }));
      await authenticityChecked();
      expect(MockNotification.instances).toHaveLength(1);
      expect(client.getPushActionsForEvent).toHaveBeenCalledWith(
        expect.anything(),
        true,
      );
    });

    it('ignores decryption of events it never saw live (backfill)', () => {
      const { svc, client } = setup();
      svc.connect();

      // No prior live timeline emit for $b1 → not pending → no notification.
      decryptedHandler(client)(event({ id: '$b1', decrypted: true }));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('does not notify when decryption fails', () => {
      const { svc, client } = setup();
      svc.connect();
      const enc = event({ id: '$e2', encrypted: true });

      timelineHandler(client)(enc, room, false, false, live);
      decryptedHandler(client)(event({ id: '$e2', failure: true }));

      expect(MockNotification.instances).toHaveLength(0);
    });

    // The SDK's setClearData puts the type and body back when a decrypt outlasts the deletion.
    it('does not present the text of a message deleted while it was decrypting', async () => {
      const { svc, client } = setup();
      svc.connect();
      const deleted = new MatrixEvent({
        type: 'm.room.encrypted',
        event_id: '$e3',
        sender: '@alice:hs',
        room_id: '!r:hs',
        content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'opaque' },
      });
      let answer: (result: { clearEvent: object }) => void = () => undefined;
      const decrypting = deleted.attemptDecryption({
        decryptEvent: () => new Promise((resolve) => (answer = resolve)),
      } as unknown as Parameters<MatrixEvent['attemptDecryption']>[0]);
      await Promise.resolve();
      timelineHandler(client)(deleted, room, false, false, live);
      deleted.makeRedacted(
        new MatrixEvent({ type: 'm.room.redaction', content: {} }),
        {} as Room,
      );
      answer({
        clearEvent: {
          type: 'm.room.message',
          content: { msgtype: 'm.text', body: 'deleted words' },
        },
      });
      await decrypting;
      expect(deleted.getOriginalContent()['body']).toBe('deleted words');

      decryptedHandler(client)(deleted);

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('does not present a message that arrives already deleted', () => {
      const { svc, client } = setup();
      svc.connect();
      const deleted = new MatrixEvent({
        type: 'm.room.message',
        event_id: '$e4',
        sender: '@alice:hs',
        room_id: '!r:hs',
        content: {},
        unsigned: {
          redacted_because: {
            type: 'm.room.redaction',
            event_id: '$redaction',
            sender: '@alice:hs',
            room_id: '!r:hs',
            origin_server_ts: 1,
            content: {},
            unsigned: {},
          },
        },
      });

      timelineHandler(client)(deleted, room, false, false, live);

      expect(MockNotification.instances).toHaveLength(0);
    });

    // A message sent without encryption into an encrypted room is not what the room's
    // members can vouch for, so its text stays out of the notification preview.
    it('does not preview the text of a plaintext message in an encrypted room', () => {
      const { svc, client } = setup();
      svc.connect();
      const encryptedRoom = { ...room, hasEncryptionStateEvent: () => true };

      timelineHandler(client)(
        event({ body: 'sent in the clear' }),
        encryptedRoom,
        false,
        false,
        live,
      );

      expect(MockNotification.instances).toHaveLength(1);
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'New message',
      });
    });

    // The client encrypts for a room its crypto store has recorded as encrypted even when
    // the room's state lacks the encryption event, so the same rule applies here.
    it('does not preview plaintext when only the crypto store knows the room is encrypted', async () => {
      const { svc, client } = setup();
      const isEncryptionEnabledInRoom = vi.fn(() => Promise.resolve(true));
      client.getCrypto.mockReturnValue({ isEncryptionEnabledInRoom });
      client.getRooms.mockReturnValue([room]);
      svc.connect();
      await vi.waitFor(() =>
        expect(isEncryptionEnabledInRoom).toHaveBeenCalledWith('!r:hs'),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      timelineHandler(client)(
        event({ body: 'sent in the clear' }),
        room,
        false,
        false,
        live,
      );

      expect(MockNotification.instances).toHaveLength(1);
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'New message',
      });
    });

    it('still previews a decrypted message in an encrypted room', async () => {
      const { svc, client } = setup();
      svc.connect();
      const encryptedRoom = { ...room, hasEncryptionStateEvent: () => true };
      client.getRoom.mockReturnValue(encryptedRoom);

      timelineHandler(client)(
        event({ id: '$e5', encrypted: true }),
        encryptedRoom,
        false,
        false,
        live,
      );
      decryptedHandler(client)(
        event({ id: '$e5', decrypted: true, body: 'sealed hello' }),
      );

      await authenticityChecked();
      expect(MockNotification.instances).toHaveLength(1);
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'sealed hello',
      });
    });

    it('previews the original, not a plaintext edit, of a decrypted message in an encrypted room', async () => {
      const { svc, client } = setup();
      svc.connect();
      const encryptedRoom = { ...room, hasEncryptionStateEvent: () => true };
      client.getRoom.mockReturnValue(encryptedRoom);

      timelineHandler(client)(
        event({ id: '$e6', encrypted: true }),
        encryptedRoom,
        false,
        false,
        live,
      );
      decryptedHandler(client)(
        event({
          id: '$e6',
          decrypted: true,
          body: 'sealed hello',
          editedBy: { sender: '@alice:hs', body: 'sent in the clear' },
        }),
      );

      await authenticityChecked();
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'sealed hello',
      });
    });

    it('previews an encrypted edit of a decrypted message in an encrypted room', async () => {
      const { svc, client } = setup();
      svc.connect();
      const encryptedRoom = { ...room, hasEncryptionStateEvent: () => true };
      client.getRoom.mockReturnValue(encryptedRoom);

      timelineHandler(client)(
        event({ id: '$e7', encrypted: true }),
        encryptedRoom,
        false,
        false,
        live,
      );
      decryptedHandler(client)(
        event({
          id: '$e7',
          decrypted: true,
          body: 'sealed hello',
          editedBy: {
            sender: '@alice:hs',
            body: 'sealed edit',
            encrypted: true,
          },
        }),
      );

      await authenticityChecked();
      expect(MockNotification.instances[0].options).toMatchObject({
        body: 'sealed edit',
      });
    });

    describe('a message whose sender is in doubt', () => {
      const { NONE, GREY, RED } = EventShieldColour;
      const deliver = (
        crypto: unknown,
        decrypted: Partial<ReturnType<typeof event>> = {},
      ) => {
        const { svc, client } = setup();
        svc.connect();
        client.getCrypto.mockReturnValue(crypto);
        const encryptedRoom = { ...room, hasEncryptionStateEvent: () => true };
        client.getRoom.mockReturnValue(encryptedRoom);
        timelineHandler(client)(
          event({ id: '$doubt', encrypted: true }),
          encryptedRoom,
          false,
          false,
          live,
        );
        decryptedHandler(client)({
          ...event({ id: '$doubt', decrypted: true, body: 'wire the money' }),
          ...decrypted,
        } as ReturnType<typeof event>);
      };
      const shown = async () => {
        await vi.waitFor(() =>
          expect(MockNotification.instances).toHaveLength(1),
        );
        return MockNotification.instances[0].options?.body;
      };

      it.each([
        ['nothing', NONE, null, true, 'wire the money'],
        ['its sender', RED, 'MISMATCHED_SENDER', true, 'New message'],
        [
          'a replaced identity',
          RED,
          'VERIFICATION_VIOLATION',
          true,
          'New message',
        ],
        [
          'a device its owner did not sign',
          RED,
          'UNSIGNED_DEVICE',
          true,
          'New message',
        ],
        // An owner without cross-signing has nothing to sign a device with.
        [
          'a device of an owner who cannot sign',
          RED,
          'UNSIGNED_DEVICE',
          false,
          'wire the money',
        ],
        [
          'who sent it',
          GREY,
          'AUTHENTICITY_NOT_GUARANTEED',
          true,
          'New message',
        ],
      ] as const)(
        'when crypto doubts %s',
        async (_doubt, colour, reason, senderHasIdentity, body) => {
          deliver(
            fakeCrypto(
              colour,
              reason && EventShieldReason[reason],
              senderHasIdentity,
            ),
          );

          expect(await shown()).toBe(body);
        },
      );

      it('shows no text when crypto cannot answer', async () => {
        deliver({
          ...fakeCrypto(),
          getEncryptionInfoForEvent: () => Promise.reject(new Error('store')),
        });

        expect(await shown()).toBe('New message');
      });

      it('shows nothing for a message deleted while it was checked', async () => {
        let redacted = false;
        const crypto = fakeCrypto();
        crypto.getEncryptionInfoForEvent.mockImplementation(async () => {
          redacted = true;
          return { shieldColour: NONE, shieldReason: null };
        });

        deliver(crypto, { isRedacted: () => redacted });
        await authenticityChecked();

        expect(crypto.getEncryptionInfoForEvent).toHaveBeenCalledOnce();
        expect(MockNotification.instances).toHaveLength(0);
      });

      it('shows nothing for an account that was removed while it was checked', async () => {
        const { svc, client } = setup();
        svc.connect();
        timelineHandler(client)(
          event({ id: '$gone', encrypted: true }),
          room,
          false,
          false,
          live,
        );
        decryptedHandler(client)(event({ id: '$gone', decrypted: true }));
        svc.disconnect();
        await authenticityChecked();

        expect(MockNotification.instances).toHaveLength(0);
      });

      it('checks the edit whose text it shows', async () => {
        const crypto = fakeCrypto();
        const edited = event({
          id: '$doubt',
          decrypted: true,
          editedBy: { sender: '@alice:hs', body: 'edited', encrypted: true },
        });

        deliver(crypto, edited);

        expect(await shown()).toBe('edited');
        expect(
          crypto.getEncryptionInfoForEvent,
        ).toHaveBeenCalledExactlyOnceWith(edited.replacingEvent());
      });
    });

    it('notifies a decrypted event at most once', async () => {
      const { svc, client } = setup();
      svc.connect();
      const enc = event({ id: '$e3', encrypted: true });

      timelineHandler(client)(enc, room, false, false, live);
      decryptedHandler(client)(event({ id: '$e3', decrypted: true }));
      // A re-decrypt (e.g. retry) must not double-notify.
      decryptedHandler(client)(event({ id: '$e3', decrypted: true }));

      await authenticityChecked();
      expect(MockNotification.instances).toHaveLength(1);
    });
  });

  describe('a call', () => {
    const callRule = (enabled: boolean) => ({
      global: {
        underride: [{ rule_id: '.m.rule.call', enabled, actions: ['notify'] }],
      },
    });
    const callEvent = (notificationType: string, decrypted: boolean) => {
      const content = { notification_type: notificationType };
      return {
        ...event({ decrypted }),
        getType: () => 'org.matrix.msc4075.rtc.notification',
        getContent: () => content,
        getOriginalContent: () => content,
        getClearContent: () => (decrypted ? content : null),
      };
    };
    /** Delivers a call event the push rules would notify for. */
    const deliver = (
      callsOn: boolean,
      notificationType: string,
      late: boolean,
    ): void => {
      const { svc, client } = setup();
      client.pushRules = callRule(callsOn);
      svc.connect();
      const arrived = late
        ? event({ encrypted: true })
        : callEvent(notificationType, false);
      timelineHandler(client)(arrived, room, false, false, live);
      if (late) decryptedHandler(client)(callEvent(notificationType, true));
    };
    const arrivals = [
      ['ring', 'readable', false],
      ['ring', 'decrypted late', true],
      ['notification', 'readable', false],
      ['notification', 'decrypted late', true],
    ] as const;

    it.each(arrivals)(
      'raises no notice for a call with calls off (%s, %s)',
      (notificationType, _arrival, late) => {
        deliver(false, notificationType, late);

        expect(MockNotification.instances).toHaveLength(0);
      },
    );

    it.each(arrivals)(
      'still raises it with calls on (%s, %s)',
      (notificationType, _arrival, late) => {
        deliver(true, notificationType, late);

        expect(MockNotification.instances).toHaveLength(1);
      },
    );

    it('still notifies of a message with calls off', () => {
      const { svc, client } = setup();
      client.pushRules = callRule(false);
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
    });
  });

  describe('an invitation', () => {
    const member = (membership: string, over: Record<string, unknown> = {}) =>
      new MatrixEvent({
        type: 'm.room.member',
        state_key: '@me:hs',
        sender: '@alice:hs',
        room_id: '!r:hs',
        content: { membership },
        ...over,
      });
    const invited = (over: Record<string, unknown> = {}) => ({
      ...room,
      getMember: () => ({ name: 'Alice' }),
      getMyMembership: () => 'invite',
      isSpaceRoom: () => false,
      ...over,
    });
    const start = (roomOver: Record<string, unknown> = {}) => {
      const run = setup();
      run.svc.connect();
      run.client.getRoom.mockReturnValue(invited(roomOver) as never);
      const call = run.client.on.mock.calls.find(
        (c) => c[0] === ClientEvent.Event,
      );
      return { ...run, receive: call?.[1] as (event: MatrixEvent) => void };
    };

    it.each([
      ['a room', {}, {}, 'Alice · General', 'Invited you to a room'],
      [
        'a space',
        { isSpaceRoom: () => true },
        {},
        'Alice · General',
        'Invited you to a space',
      ],
      [
        'a direct chat',
        { name: 'Alice' },
        { is_direct: true },
        'Alice',
        'Invited you to chat',
      ],
    ])(
      'to %s raises a notification',
      (_kind, roomOver, content, title, body) => {
        const { receive, activations } = start(roomOver);

        receive(
          member('invite', { content: { membership: 'invite', ...content } }),
        );

        expect(MockNotification.instances).toHaveLength(1);
        expect(MockNotification.instances[0]).toMatchObject({
          title,
          options: { body },
        });
        expect(activations).toEqual([]);
      },
    );

    it('notifies once, and again after it was answered', () => {
      let membership = 'invite';
      const { receive } = start({ getMyMembership: () => membership });

      receive(member('invite'));
      receive(member('invite'));
      expect(MockNotification.instances).toHaveLength(1);

      membership = 'leave';
      receive(member('leave'));
      membership = 'invite';
      receive(member('invite'));
      expect(MockNotification.instances).toHaveLength(2);
    });

    it.each([
      ['someone else', { state_key: '@bob:hs' }],
      [
        'another part of the room, its name',
        { type: 'm.room.name', state_key: '' },
      ],
    ])('ignores the event of %s', (_who, over) => {
      const { receive } = start();

      receive(member('invite', over));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('stays quiet for one push already showed while the app was away', () => {
      vi.useFakeTimers();
      try {
        const { svc, client } = setup({ backgroundDelivery: 'push' });
        svc.connect();
        client.getRoom.mockReturnValue(invited() as never);
        vi.advanceTimersByTime(60_000);
        document.dispatchEvent(new Event('visibilitychange'));

        const call = client.on.mock.calls.find(
          (c) => c[0] === ClientEvent.Event,
        );
        (call?.[1] as (event: MatrixEvent) => void)(
          member('invite', { unsigned: { age: 30_000 } }),
        );

        expect(MockNotification.instances).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('stays quiet when the rule is off', () => {
      const { receive, client } = start();
      client.getPushActionsForEvent.mockReturnValue({
        notify: false,
        tweaks: {},
      });

      receive(member('invite'));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('stays quiet for a person the account ignores', () => {
      const { receive, client } = start();
      Object.assign(client, {
        isUserIgnored: (id: string) => id === '@alice:hs',
      });

      receive(member('invite'));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('stays quiet for one that was already answered elsewhere', () => {
      const { receive } = start({ getMyMembership: () => 'join' });

      receive(member('invite'));
      receive(member('join'));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('stays quiet for one that was already waiting at the start, also when it is sent again', () => {
      const { receive, synced } = start();
      synced.current = false;
      receive(member('invite'));

      synced.current = true;
      receive(member('invite'));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('stays quiet for one from before notifications were on, when it is sent again', () => {
      const { svc, client } = setup();
      client.getRooms.mockReturnValue([invited()]);
      client.getRoom.mockReturnValue(invited() as never);
      svc.connect();
      const call = client.on.mock.calls.find((c) => c[0] === ClientEvent.Event);

      (call?.[1] as (event: MatrixEvent) => void)(member('invite'));

      expect(MockNotification.instances).toHaveLength(0);
    });

    it('remembers one after many message notifications', () => {
      const { receive, client } = start();
      receive(member('invite'));
      for (let i = 0; i <= 500; i++) {
        timelineHandler(client)(
          event({ id: `$m${i}` }),
          room,
          false,
          false,
          live,
        );
      }
      MockNotification.instances = [];

      receive(member('invite'));

      expect(MockNotification.instances).toHaveLength(0);
    });
  });

  describe('retired account data', () => {
    it('copies legacy-only account data when the notifier is built, without settings', () => {
      const stored: Record<string, unknown> = {
        [LEGACY_NOTIFICATION_SOUND_EVENT]: { enabled: false },
        [LEGACY_REACTION_NOTIFICATION_EVENT]: { enabled: true },
      };
      const legacy = accountDataClient('@me:hs', stored);
      const { svc } = setup({
        clients: new Map([['@me:hs', legacy as never]]),
      });

      svc.connect();

      expect(legacy.setAccountData).toHaveBeenCalledWith(
        NOTIFICATION_SOUND_EVENT,
        { enabled: false },
      );
      expect(legacy.setAccountData).toHaveBeenCalledWith(
        REACTION_NOTIFICATION_EVENT,
        { enabled: true },
      );
    });

    it('copies for a background account too', () => {
      const bg = accountDataClient('@bg:hs', {
        [LEGACY_NOTIFICATION_SOUND_EVENT]: { enabled: false },
      });
      const { svc } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        clients: new Map([
          ['@me:hs', fakeClient('@me:hs') as never],
          ['@bg:hs', bg as never],
        ]),
      });

      svc.connect();

      expect(bg.setAccountData).toHaveBeenCalledWith(NOTIFICATION_SOUND_EVENT, {
        enabled: false,
      });
    });

    it('copies when the account data arrives after the notifier is built', () => {
      const stored: Record<string, unknown> = {};
      const late = accountDataClient('@me:hs', stored);
      const { svc } = setup({
        clients: new Map([['@me:hs', late as never]]),
      });
      svc.connect();
      expect(late.setAccountData).not.toHaveBeenCalled();

      stored[LEGACY_REACTION_NOTIFICATION_EVENT] = { enabled: true };
      handlerFor(late, ClientEvent.AccountData)();

      expect(late.setAccountData).toHaveBeenCalledTimes(1);
      expect(late.setAccountData).toHaveBeenCalledWith(
        REACTION_NOTIFICATION_EVENT,
        { enabled: true },
      );
    });

    it('copies nothing when the new names already exist', () => {
      const current = accountDataClient('@me:hs', {
        [NOTIFICATION_SOUND_EVENT]: { enabled: true },
        [LEGACY_NOTIFICATION_SOUND_EVENT]: { enabled: false },
        [REACTION_NOTIFICATION_EVENT]: { enabled: false },
        [LEGACY_REACTION_NOTIFICATION_EVENT]: { enabled: true },
      });
      const { svc } = setup({
        clients: new Map([['@me:hs', current as never]]),
      });

      svc.connect();

      expect(current.setAccountData).not.toHaveBeenCalled();
    });

    it('unbinds the account-data listener on disconnect', () => {
      const client = accountDataClient('@me:hs', {});
      const { svc } = setup({
        clients: new Map([['@me:hs', client as never]]),
      });
      svc.connect();
      const bound = handlerFor(client, ClientEvent.AccountData);

      svc.disconnect();

      expect(client.off).toHaveBeenCalledWith(ClientEvent.AccountData, bound);
    });

    it('copies for an account that denied notification permission', () => {
      MockNotification.permission = 'denied';
      const legacy = accountDataClient('@me:hs', {
        [LEGACY_NOTIFICATION_SOUND_EVENT]: { enabled: false },
        [LEGACY_REACTION_NOTIFICATION_EVENT]: { enabled: true },
      });
      const { svc, health } = setup({
        clients: new Map([['@me:hs', legacy as never]]),
      });

      svc.connect();

      expect(health.at(-1)).toBe('notification-presentation-disabled');
      expect(legacy.setAccountData).toHaveBeenCalledWith(
        NOTIFICATION_SOUND_EVENT,
        { enabled: false },
      );
      expect(legacy.setAccountData).toHaveBeenCalledWith(
        REACTION_NOTIFICATION_EVENT,
        { enabled: true },
      );
    });

    it('copies on a host where notification presentation is unsupported', () => {
      const legacy = accountDataClient('@me:hs', {
        [LEGACY_NOTIFICATION_SOUND_EVENT]: { enabled: false },
      });
      const requestPermission = vi.fn(() => of({ kind: 'completed' as const }));
      const { svc, health } = setup({
        clients: new Map([['@me:hs', legacy as never]]),
        hostNotifications: {
          support: () =>
            of({ kind: 'unavailable' as const, reason: 'not-supported' }),
          activated: NEVER,
          requestPermission,
          present: () => of({ kind: 'completed' as const }),
        },
      });

      svc.connect();

      expect(health.at(-1)).toBe('notification-presentation-unsupported');
      expect(requestPermission).not.toHaveBeenCalled();
      expect(legacy.setAccountData).toHaveBeenCalledWith(
        NOTIFICATION_SOUND_EVENT,
        { enabled: false },
      );
    });

    it('copies account data that arrives later without notification permission', () => {
      MockNotification.permission = 'denied';
      const stored: Record<string, unknown> = {};
      const late = accountDataClient('@me:hs', stored);
      const { svc } = setup({
        clients: new Map([['@me:hs', late as never]]),
      });
      svc.connect();
      expect(late.setAccountData).not.toHaveBeenCalled();

      stored[LEGACY_NOTIFICATION_SOUND_EVENT] = { enabled: false };
      late.emit(ClientEvent.AccountData);

      expect(late.setAccountData).toHaveBeenCalledExactlyOnceWith(
        NOTIFICATION_SOUND_EVENT,
        { enabled: false },
      );
    });

    it('stops copying for an account once it is removed', () => {
      MockNotification.permission = 'denied';
      const stored: Record<string, unknown> = {};
      const bg = accountDataClient('@bg:hs', stored);
      const { svc, accountIds } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        clients: new Map([
          ['@me:hs', fakeClient('@me:hs') as never],
          ['@bg:hs', bg as never],
        ]),
      });
      svc.connect();
      expect(bg.on).toHaveBeenCalledWith(
        ClientEvent.AccountData,
        expect.any(Function),
      );

      accountIds.set(['@me:hs']);
      TestBed.inject(ApplicationRef).tick();
      stored[LEGACY_NOTIFICATION_SOUND_EVENT] = { enabled: false };
      bg.emit(ClientEvent.AccountData);

      expect(bg.setAccountData).not.toHaveBeenCalled();
    });

    it('stops copying once the service stops', () => {
      MockNotification.permission = 'denied';
      const stored: Record<string, unknown> = {};
      const client = accountDataClient('@me:hs', stored);
      const { svc } = setup({
        clients: new Map([['@me:hs', client as never]]),
      });
      svc.connect();
      expect(client.on).toHaveBeenCalledWith(
        ClientEvent.AccountData,
        expect.any(Function),
      );

      svc.disconnect();
      stored[LEGACY_NOTIFICATION_SOUND_EVENT] = { enabled: false };
      client.emit(ClientEvent.AccountData);

      expect(client.setAccountData).not.toHaveBeenCalled();
    });
  });

  describe('multiple accounts', () => {
    it('notifies for a live message on a background (non-active) account', () => {
      // Focused on the same room id on the ACTIVE account — a background account's
      // message to that room id must still notify (the user isn't looking at it there).
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      const { svc, clients, timeline } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        active: '@me:hs',
      });
      ngMocks.stubMember(timeline, 'openRoomId', '!r:hs');
      svc.connect();

      timelineHandler(clients.get('@bg:hs')!)(
        event(),
        room,
        false,
        false,
        live,
      );

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('scores push rules against the account the event is on', () => {
      const { svc, clients } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        active: '@me:hs',
      });
      const bg = clients.get('@bg:hs')!;
      bg.getPushActionsForEvent.mockReturnValue({ notify: false, tweaks: {} });
      svc.connect();

      timelineHandler(bg)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(0);
      expect(bg.getPushActionsForEvent).toHaveBeenCalled();
    });

    it('keeps the owning account in the emitted activation', () => {
      const { svc, clients, activations } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        active: '@me:hs',
      });
      svc.connect();
      timelineHandler(clients.get('@bg:hs')!)(
        event(),
        room,
        false,
        false,
        live,
      );

      MockNotification.instances[0].onclick?.();

      expect(activations).toEqual([
        {
          accountId: '@bg:hs',
          roomId: '!r:hs',
          eventId: '$event',
        },
      ]);
    });

    it('attaches to and notifies for an account that goes live after connect()', () => {
      // The other multi-account tests pre-populate both accounts before connect();
      // here @bg warm-starts and only appears in accountIds() afterwards, so the
      // effect-driven attach is what must bind its listeners.
      const { svc, clients, accountIds } = setup({
        accounts: ['@me:hs'],
        active: '@me:hs',
      });
      svc.connect();

      const bg = fakeClient('@bg:hs');
      clients.set('@bg:hs', bg);
      accountIds.set(['@me:hs', '@bg:hs']);
      TestBed.inject(ApplicationRef).tick(); // flush the reconcile effect

      expect(bg.on).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      );
      expect(bg.on).toHaveBeenCalledWith(
        MatrixEventEvent.Decrypted,
        expect.any(Function),
      );

      timelineHandler(bg)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('detaches listeners and clears the dedupe when an account signs out (reconcile)', () => {
      const { svc, clients, accountIds } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        active: '@me:hs',
      });
      svc.connect();
      const bg = clients.get('@bg:hs')!;

      // @bg notifies event $x once — its dedupe key is now recorded.
      timelineHandler(bg)(event({ id: '$x' }), room, false, false, live);
      expect(MockNotification.instances).toHaveLength(1);

      // @bg signs out: it drops out of accountIds() and the reconcile effect runs.
      accountIds.set(['@me:hs']);
      TestBed.inject(ApplicationRef).tick();

      expect(bg.off).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      );
      expect(bg.off).toHaveBeenCalledWith(
        MatrixEventEvent.Decrypted,
        expect.any(Function),
      );

      // @bg is re-added and the SAME live event fires again. A stale dedupe key
      // would silently suppress it; forgetAccount() dropped it, so it notifies anew.
      accountIds.set(['@me:hs', '@bg:hs']);
      TestBed.inject(ApplicationRef).tick();
      timelineHandler(bg)(event({ id: '$x' }), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(2);
    });

    it('re-binds when an account is handed a NEW client object', () => {
      // Re-adding / re-authenticating an already signed-in account stops the old client
      // and creates a new one under the same user id. Keying the notifier by user id
      // alone strands it on the stopped client, and that account silently stops
      // producing notifications.
      const { svc, clients, accountIds } = setup({ accounts: ['@me:hs'] });
      svc.connect();
      const old = clients.get('@me:hs')!;

      const fresh = fakeClient('@me:hs');
      clients.set('@me:hs', fresh);
      accountIds.set(['@me:hs']); // same id, new client
      TestBed.inject(ApplicationRef).tick();

      expect(old.off).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      );
      expect(fresh.on).toHaveBeenCalledTimes(5); // AccountData copy + Sync + Timeline + Decrypted + Event

      timelineHandler(fresh)(event(), room, false, false, live);

      expect(MockNotification.instances).toHaveLength(1);
    });

    it('stays dormant across sign-out and attaches a later login in the same app session', () => {
      const { svc, clients, accountIds } = setup({ accounts: ['@me:hs'] });
      svc.connect();
      const me = clients.get('@me:hs')!;

      accountIds.set([]); // logout: the client is gone
      TestBed.inject(ApplicationRef).tick();

      expect(me.off).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      );

      const next = fakeClient('@next:hs');
      clients.set('@next:hs', next);
      accountIds.set(['@next:hs']);
      TestBed.inject(ApplicationRef).tick();

      expect(next.on).toHaveBeenCalledTimes(5);
    });

    it('does not offer Web permission until the session has an account', () => {
      MockNotification.permission = 'default';
      const { svc, clients, accountIds, health } = setup({
        accounts: [],
        active: '',
      });

      svc.connect();
      expect(health.at(-1)).toBe('notification-presentation-not-demanded');

      clients.set('@next:hs', fakeClient('@next:hs'));
      accountIds.set(['@next:hs']);
      TestBed.inject(ApplicationRef).tick();

      expect(health.at(-1)).toBe('notification-permission-undecided');
    });

    it('skips a warm-starting account with no client yet, attaching once it appears', () => {
      // @bg is signed in (present in accountIds) but its client is still warm-starting,
      // so clientFor('@bg:hs') returns null when connect() first reconciles.
      const { svc, clients, accountIds } = setup({
        accounts: ['@me:hs'],
        active: '@me:hs',
      });
      accountIds.set(['@me:hs', '@bg:hs']);

      // The null client must be skipped, not passed to buildNotifier — no throw.
      expect(() => svc.connect()).not.toThrow();

      // Warm start completes: @bg's client goes live and a later reconcile re-runs.
      const bg = fakeClient('@bg:hs');
      clients.set('@bg:hs', bg);
      accountIds.set(['@me:hs', '@bg:hs']); // new array ref → effect re-runs
      TestBed.inject(ApplicationRef).tick();

      // Attached exactly once: the account-data copy + Sync + Timeline + Decrypted.
      expect(bg.on).toHaveBeenCalledTimes(5);
      expect(bg.on).toHaveBeenCalledWith(
        RoomEvent.Timeline,
        expect.any(Function),
      );
      expect(bg.on).toHaveBeenCalledWith(
        MatrixEventEvent.Decrypted,
        expect.any(Function),
      );
    });
  });

  describe('web service worker', () => {
    afterEach(() => {
      // Drop the stubbed serviceWorker so other tests fall back to the ctor.
      Reflect.deleteProperty(navigator, 'serviceWorker');
    });

    function stubServiceWorker(showNotification = vi.fn()) {
      const registration = { showNotification };
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          controller: {},
          ready: Promise.resolve(registration),
        },
      });
      return { showNotification };
    }

    it('shows via the SW registration when one controls the page', async () => {
      const { showNotification } = stubServiceWorker();
      const { svc, client } = setup();
      svc.connect();

      timelineHandler(client)(event(), room, false, false, live);
      await Promise.resolve(); // let navigator.serviceWorker.ready resolve
      await Promise.resolve(); // let the adapter's finite presentation command emit

      expect(showNotification).toHaveBeenCalledWith('Alice · General', {
        body: 'hello there',
        tag: '@me:hs !r:hs',
        data: expect.objectContaining({
          accountId: '@me:hs',
          roomId: '!r:hs',
          eventId: '$event',
        }),
        // Sound is on unless the account says otherwise, so the default is audible.
        silent: false,
      });
      // Did NOT fall back to the renderer Notification constructor.
      expect(MockNotification.instances).toHaveLength(0);
    });

    it('treats a constructor throw as unsupported (no crash)', () => {
      vi.stubGlobal(
        'Notification',
        class {
          static permission = 'granted';
          constructor() {
            throw new Error('not supported on this platform');
          }
        },
      );
      const { svc, client } = setup();
      svc.connect();

      expect(() =>
        timelineHandler(client)(event(), room, false, false, live),
      ).not.toThrow();
    });
  });

  describe('desktop (Electron main-process bridge)', () => {
    let harness: ReturnType<typeof desktopBridge>;

    beforeEach(() => {
      harness = desktopBridge();
      vi.stubGlobal('trinityDesktop', harness.bridge);
    });

    it('routes notifications through the main process, not the Web API', async () => {
      // Electron auto-grants Web permission and never prompts; the bridge path
      // must work regardless of the renderer Web permission state.
      MockNotification.permission = 'default';
      const { svc, client } = setup();
      svc.connect();
      await settleDesktopNegotiation();

      expect(MockNotification.requestPermission).not.toHaveBeenCalled();
      expect(
        harness.bridge.capabilities.notificationPresentation.subscribeClicks,
      ).toHaveBeenCalledTimes(1);

      timelineHandler(client)(event(), room, false, false, live);

      expect(
        harness.bridge.capabilities.notificationPresentation.present,
      ).toHaveBeenCalledTimes(1);
      expect(
        harness.bridge.capabilities.notificationPresentation.present,
      ).toHaveBeenCalledWith({
        title: 'Alice · General',
        body: 'hello there',
        tag: '@me:hs !r:hs',
        destination: {
          accountId: '@me:hs',
          roomId: '!r:hs',
          eventId: '$event',
        },
        // The desktop shell never sees NotificationOptions, so it is told separately.
        silent: false,
      });
      // Did NOT fall back to the renderer Web Notification.
      expect(MockNotification.instances).toHaveLength(0);
    });

    it('notifies even when the Web Notification permission is not granted', async () => {
      MockNotification.permission = 'denied';
      const { svc, client } = setup();
      svc.connect();
      await settleDesktopNegotiation();

      timelineHandler(client)(event(), room, false, false, live);

      expect(
        harness.bridge.capabilities.notificationPresentation.present,
      ).toHaveBeenCalledTimes(1);
      expect(MockNotification.instances).toHaveLength(0);
    });

    it('still honors gating (own messages / focus / push rules)', async () => {
      const { svc, client } = setup();
      svc.connect();
      await settleDesktopNegotiation();

      timelineHandler(client)(
        event({ sender: '@me:hs' }),
        room,
        false,
        false,
        live,
      );

      expect(
        harness.bridge.capabilities.notificationPresentation.present,
      ).not.toHaveBeenCalled();
    });

    it('emits the destination when a forwarded click arrives', async () => {
      const { svc, activations } = setup();
      svc.connect();
      await settleDesktopNegotiation();

      harness.emitClick('!r:hs');

      expect(activations).toEqual([
        {
          accountId: '@me:hs',
          roomId: '!r:hs',
          eventId: '$event',
        },
      ]);
    });

    it('preserves the account when a forwarded click carries it', async () => {
      const { svc, activations } = setup({
        accounts: ['@me:hs', '@bg:hs'],
        active: '@me:hs',
      });
      svc.connect();
      await settleDesktopNegotiation();

      harness.emitClick('!r:hs', '@bg:hs');

      expect(activations[0]?.accountId).toBe('@bg:hs');
    });

    it('unsubscribes from main-process clicks on disconnect', async () => {
      const { svc } = setup();
      svc.connect();
      await settleDesktopNegotiation();

      svc.disconnect();

      expect(harness.unsubscribe).toHaveBeenCalledTimes(1);
    });
  });
});
