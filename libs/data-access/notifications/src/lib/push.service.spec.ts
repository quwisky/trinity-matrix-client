import { signal } from '@angular/core';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, from } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_APP_ID, PUSH_CONFIG, type PushConfig } from './push-config';
import { PushService } from './push.service';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { SessionStorageService } from '@trinity/platform-native';

// Shared, mutable mock state — hoisted so the vi.mock factories can close over it.
const h = vi.hoisted(() => {
  const listeners: Record<string, (arg: unknown) => void> = {};
  const handles: { remove: ReturnType<typeof vi.fn> }[] = [];
  const state = {
    platform: 'ios',
    permission: 'granted' as string,
    // Android only: whether the host has Firebase (the PushHandoff plugin answers).
    canRegister: true,
  };
  const handoff = {
    registrationAvailable: vi.fn(async () => ({ value: state.canRegister })),
  };
  const push = {
    requestPermissions: vi.fn(async () => ({ receive: state.permission })),
    register: vi.fn(async () => undefined),
    createChannel: vi.fn(async () => undefined),
    addListener: vi.fn(async (event: string, cb: (arg: unknown) => void) => {
      listeners[event] = cb;
      const handle = { remove: vi.fn(async () => undefined) };
      handles.push(handle);
      return handle;
    }),
    removeAllListeners: vi.fn(async () => undefined),
  };
  return { listeners, handles, state, push, handoff };
});

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => h.handoff),
  Capacitor: {
    getPlatform: () => h.state.platform,
    // Electron reports isNativePlatform() === true but has no push plugin — the
    // service must NOT rely on this (see the electron test below).
    isNativePlatform: () => h.state.platform !== 'web',
    isPluginAvailable: () =>
      h.state.platform === 'ios' || h.state.platform === 'android',
  },
}));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: h.push }));
const CONFIG: PushConfig = {
  gatewayUrl: 'https://push.example/_matrix/push/v1/notify',
  appId: 'dev.trinityproject.trinity',
};

/**
 * A stateful fake of one account's client: an in-memory pusher store keyed by
 * (app_id, pushkey), so setPusher/removePusher/getPushers behave like a homeserver
 * rather than returning fixed values. This makes the readback verification exercise real
 * state — a pusher only reads back if it was actually set — while each method stays a spy
 * the tests can assert on or override with `mockRejectedValueOnce`.
 */
function makeClient() {
  const pushers: { app_id: string; pushkey: string; data: { url: string } }[] =
    [];
  return {
    getDeviceId: vi.fn(() => 'DEV1'),
    setPusher: vi.fn(async (p: (typeof pushers)[number]) => {
      // The homeserver replaces this user's own pusher for the same (app_id, pushkey).
      const i = pushers.findIndex(
        (x) => x.app_id === p.app_id && x.pushkey === p.pushkey,
      );
      if (i >= 0) pushers[i] = p;
      else pushers.push(p);
      return {};
    }),
    removePusher: vi.fn(async (pushkey: string, appId: string) => {
      const i = pushers.findIndex(
        (x) => x.app_id === appId && x.pushkey === pushkey,
      );
      if (i >= 0) pushers.splice(i, 1);
      return {};
    }),
    getPushers: vi.fn(async () => ({ pushers: [...pushers] })),
  };
}

function setup(
  opts: {
    config?: PushConfig | null;
    accounts?: string[];
    active?: string;
  } = {},
) {
  const ids = opts.accounts ?? ['@me:hs'];
  const active = opts.active ?? ids[0];
  const clients = new Map(ids.map((id) => [id, makeClient()]));
  const accountIds = signal<readonly string[]>(ids);
  const activeUserId = signal<string | null>(active);
  TestBed.configureTestingModule({
    providers: [
      // The injector is reset between tests, which drops the test setup's translations.
      provideI18nTesting(),
      PushService,
      MockProvider(MatrixClientService, {
        isInitialized: true,
        accountIds: accountIds.asReadonly(),
        activeUserId: activeUserId.asReadonly(),
        all: () =>
          [...clients.entries()].map(
            ([userId, client]) => ({ userId, client }) as never,
          ),
        clientFor: (id: string) => (clients.get(id) as never) ?? null,
        pushTag: (id: string) => `tag-${id}`,
      }),
      MockProvider(SessionStorageService, {
        accountTagged: (tag) =>
          from(Promise.resolve(ids.find((id) => `tag-${id}` === tag) ?? null)),
      }),
      {
        provide: PUSH_CONFIG,
        useValue: 'config' in opts ? opts.config : CONFIG,
      },
    ],
  });
  const svc = TestBed.inject(PushService);
  const activations: unknown[] = [];
  const lifetime = svc
    .run()
    .subscribe((activation) => activations.push(activation));
  return {
    svc,
    clients,
    client: clients.get(active)!,
    activations,
    lifetime,
  };
}

/** Let the fire-and-forget `setPusher` microtasks settle. */
const flush = () => new Promise((r) => setTimeout(r));

describe('PushService', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    h.state.platform = 'ios';
    h.state.permission = 'granted';
    h.state.canRegister = true;
    for (const k of Object.keys(h.listeners)) delete h.listeners[k];
    h.handles.length = 0;
    vi.clearAllMocks();
  });

  it('registers a Matrix pusher with the device token on iOS', async () => {
    const { svc, client } = setup();

    await firstValueFrom(svc.register());
    expect(h.push.requestPermissions).toHaveBeenCalled();
    expect(h.push.register).toHaveBeenCalled();

    // The plugin delivers the APNs/FCM token via the `registration` event.
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    expect(client.setPusher).toHaveBeenCalledWith(
      expect.objectContaining({
        app_id: 'dev.trinityproject.trinity.ios',
        pushkey: 'TOKEN123',
        kind: 'http',
        app_display_name: 'Trinity Chat',
        // Must be true: all accounts share one device token, so `false` would make
        // each account's registration delete the previous account's pusher when both
        // live on the same homeserver (verified against Synapse).
        append: true,
        // Tagged with the owning account so the gateway can fan out per account.
        data: {
          url: CONFIG.gatewayUrl,
          format: 'event_id_only',
          trinity_user_id: 'tag-@me:hs',
          // Asks the gateway for a push the device renders itself (data-only on
          // Android, mutable-content on iOS).
          trinity_render: 'device',
        },
      }),
    );
  });

  it('registers a pusher on every account, each tagged by its user id', async () => {
    const { clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });
    const svc = TestBed.inject(PushService);

    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    for (const [userId, client] of clients) {
      expect(client.setPusher).toHaveBeenCalledWith(
        expect.objectContaining({
          pushkey: 'TOKEN123',
          data: expect.objectContaining({ trinity_user_id: `tag-${userId}` }),
        }),
      );
    }
  });

  it('asks for device rendering on every account pusher', async () => {
    const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });

    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    for (const client of clients.values()) {
      expect(client.setPusher).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            format: 'event_id_only',
            trinity_render: 'device',
          }),
        }),
      );
    }
  });

  it('creates the Android notification channel before registering', async () => {
    h.state.platform = 'android';
    const { svc } = setup();

    await firstValueFrom(svc.register());

    expect(h.push.createChannel).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'messages' }),
    );
    expect(h.push.register).toHaveBeenCalled();
  });

  it('stays quietly unavailable on an Android build that cannot register', async () => {
    // Without Firebase the plugin's Android register() would crash the app.
    h.state.platform = 'android';
    h.state.canRegister = false;
    const { svc, client } = setup();

    await firstValueFrom(svc.register());

    expect(h.push.register).not.toHaveBeenCalled();
    expect(client.setPusher).not.toHaveBeenCalled();
    expect(svc.runtimeStatus()).toEqual({
      status: 'unsupported',
      code: 'push-registration-unsupported',
    });
    expect(svc.registration()).toEqual({ status: 'idle' });
  });

  it('no-ops on web (plugin unavailable)', async () => {
    h.state.platform = 'web';
    const { svc, client } = setup();

    await firstValueFrom(svc.register());

    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.push.register).not.toHaveBeenCalled();
    expect(client.setPusher).not.toHaveBeenCalled();
  });

  it('no-ops on Electron even though isNativePlatform() is true', async () => {
    h.state.platform = 'electron';
    const { svc } = setup();

    await firstValueFrom(svc.register());

    expect(h.push.requestPermissions).not.toHaveBeenCalled();
    expect(h.push.register).not.toHaveBeenCalled();
  });

  it('no-ops when no push config is provided', async () => {
    const { svc } = setup({ config: null });

    await firstValueFrom(svc.register());

    expect(h.push.requestPermissions).not.toHaveBeenCalled();
  });

  describe('background delivery', () => {
    async function registerWithToken(svc: PushService): Promise<void> {
      await firstValueFrom(svc.register());
      h.listeners['registration']?.({ value: 'TOKEN123' });
      await flush();
    }

    it('hands the background to native push once Android pushers carry the token', async () => {
      h.state.platform = 'android';
      const { svc } = setup();
      expect(svc.backgroundDelivery()).toBe('app');

      await registerWithToken(svc);

      expect(svc.runtimeStatus().status).toBe('available');
      expect(svc.backgroundDelivery()).toBe('push');
    });

    it('names the pusher after the app when the client has no device ID', async () => {
      const { svc, client } = setup();
      client.getDeviceId.mockReturnValue(null as never);

      await registerWithToken(svc);

      expect(client.setPusher).toHaveBeenCalledWith(
        expect.objectContaining({ device_display_name: 'Trinity Chat' }),
      );
    });

    it('keeps the background with the app on Android when permission is denied', async () => {
      h.state.platform = 'android';
      h.state.permission = 'denied';
      const { svc } = setup();

      // A denied permission never reaches the OS registration, so no token arrives.
      await firstValueFrom(svc.register());

      expect(svc.runtimeStatus().status).toBe('disabled');
      expect(svc.registration()).toEqual({
        status: 'error',
        message:
          'Notifications are turned off for Trinity Chat in system settings.',
      });
      expect(svc.backgroundDelivery()).toBe('app');
    });

    it('keeps the background with the app on Android when the homeserver refuses the pusher', async () => {
      h.state.platform = 'android';
      const { svc, client } = setup();
      client.setPusher.mockRejectedValueOnce(new Error('server down'));

      await registerWithToken(svc);

      expect(svc.runtimeStatus().status).toBe('degraded');
      expect(svc.backgroundDelivery()).toBe('app');
    });

    it('hands only the accounts whose pusher was applied to native push', async () => {
      h.state.platform = 'android';
      const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });
      clients
        .get('@alt:hs')!
        .setPusher.mockRejectedValueOnce(new Error('server down'));

      await registerWithToken(svc);

      expect(svc.runtimeStatus().status).toBe('degraded');
      expect(svc.backgroundDeliveryFor('@me:hs')).toBe('push');
      expect(svc.backgroundDeliveryFor('@alt:hs')).toBe('app');
    });

    it('keeps the app notifying for every account whose pusher the homeserver dropped', async () => {
      h.state.platform = 'android';
      const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });
      for (const client of clients.values()) {
        client.getPushers.mockResolvedValue({ pushers: [] });
      }

      await registerWithToken(svc);

      expect(svc.backgroundDeliveryFor('@me:hs')).toBe('app');
      expect(svc.backgroundDeliveryFor('@alt:hs')).toBe('app');
    });

    it('still checks the next account when one readback fails', async () => {
      h.state.platform = 'android';
      const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });
      clients.get('@me:hs')!.getPushers.mockRejectedValue(new Error('offline'));
      clients.get('@alt:hs')!.getPushers.mockResolvedValue({ pushers: [] });

      await registerWithToken(svc);

      expect(svc.backgroundDeliveryFor('@me:hs')).toBe('push');
      expect(svc.backgroundDeliveryFor('@alt:hs')).toBe('app');
    });

    it('hands the background to native push on iOS too, where a call keeps the app running', async () => {
      const { svc } = setup();
      expect(svc.backgroundDeliveryFor('@me:hs')).toBe('app');

      await registerWithToken(svc);

      expect(svc.backgroundDeliveryFor('@me:hs')).toBe('push');
      expect(svc.notifiesFromBackgroundSync()).toBe(false);
    });

    it('keeps the background with the app on Android without a gateway', async () => {
      h.state.platform = 'android';
      const { svc } = setup({ config: null });

      await registerWithToken(svc);

      expect(svc.backgroundDelivery()).toBe('app');
    });

    it('returns the background to the app when push is torn down', async () => {
      h.state.platform = 'android';
      const { svc } = setup();
      await registerWithToken(svc);

      await firstValueFrom(svc.unregister());

      expect(svc.backgroundDelivery()).toBe('app');
    });

    it('needs background sync on Android until push delivers, never on iOS', async () => {
      h.state.platform = 'android';
      const android = setup().svc;
      expect(android.notifiesFromBackgroundSync()).toBe(true);
      await registerWithToken(android);
      expect(android.notifiesFromBackgroundSync()).toBe(false);

      TestBed.resetTestingModule();
      h.state.platform = 'ios';
      expect(setup().svc.notifiesFromBackgroundSync()).toBe(false);
    });

    it('leaves web with the app', async () => {
      h.state.platform = 'web';
      const { svc } = setup();

      await firstValueFrom(svc.register());

      expect(svc.backgroundDelivery()).toBe('app');
    });
  });

  describe('registration state', () => {
    it('starts idle', () => {
      const { svc } = setup();
      expect(svc.registration()).toEqual({ status: 'idle' });
    });

    it('reports applied with the account count after a successful round', async () => {
      const { svc } = setup({ accounts: ['@me:hs', '@alt:hs'] });

      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      const state = svc.registration();
      expect(state.status).toBe('applied');
      expect(state).toMatchObject({ status: 'applied', accounts: 2 });
      expect(state.status === 'applied' && state.at).toBeGreaterThan(0);
    });

    it('records the homeserver error instead of swallowing it, and still completes', async () => {
      const { svc, client } = setup();
      // A MatrixError carries the human text in `data.error` — the notify-path
      // rejection a mistyped gateway produces.
      client.setPusher.mockRejectedValueOnce({
        message: 'MatrixError: [400]',
        data: { error: "Config Error: 'url' must have a path of ..." },
      });

      // register() must resolve normally — the observable does not error out.
      await expect(firstValueFrom(svc.register())).resolves.toBeUndefined();
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(svc.registration()).toEqual({
        status: 'error',
        message: "Config Error: 'url' must have a path of ...",
      });
    });

    it('falls back to a generic message when the rejection carries no text', async () => {
      const { svc, client } = setup();
      client.setPusher.mockRejectedValueOnce(undefined);

      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(svc.registration()).toMatchObject({ status: 'error' });
    });

    it('downgrades to an error if the homeserver accepted but did not keep the pusher', async () => {
      // setPusher resolves (200) but the pusher is absent on readback — the accept-and-
      // drop a non-Synapse homeserver can exhibit. This is the case setPusher's own
      // return value cannot catch.
      const { svc, client } = setup();
      client.getPushers.mockResolvedValue({ pushers: [] });

      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(svc.registration().status).toBe('error');
    });

    it('leaves the applied state standing when the readback itself fails', async () => {
      // A failed GET is inconclusive — the pusher was accepted, so a transient network
      // error on the readback must not report the registration as broken.
      const { svc, client } = setup();
      client.getPushers.mockRejectedValue(new Error('network'));

      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(svc.registration().status).toBe('applied');
    });

    it('returns to idle when all pushers are torn down', async () => {
      const { svc } = setup();
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      expect(svc.registration().status).toBe('applied');

      await firstValueFrom(svc.unregister());

      expect(svc.registration()).toEqual({ status: 'idle' });
    });
  });

  it('does not register a pusher when permission is denied', async () => {
    h.state.permission = 'denied';
    const { svc, client } = setup();

    await firstValueFrom(svc.register());

    expect(h.push.register).not.toHaveBeenCalled();
    expect(client.setPusher).not.toHaveBeenCalled();
    // Push is the ONLY delivery path on mobile, so a denial has to be visible in
    // settings — "denied" and "never attempted" must not both read as idle.
    expect(svc.registration()).toMatchObject({ status: 'error' });
  });

  describe('a refused device token', () => {
    it('surfaces the registrationError and lets a later register() retry', async () => {
      // FCM/APNs refuses the token AFTER the one-time OS flow has been marked as run.
      // Without releasing that guard the refusal is silent AND permanent: no pusher,
      // no notifications, and no way back for the lifetime of the process.
      const { svc, client } = setup();
      await firstValueFrom(svc.register());

      h.listeners['registrationError']({ error: 'SENDER_ID_MISMATCH' });

      expect(svc.registration()).toEqual({
        status: 'error',
        message: 'SENDER_ID_MISMATCH',
      });

      // The retry gets as far as the OS again, and a token this time registers pushers.
      await firstValueFrom(svc.register());
      expect(h.push.register).toHaveBeenCalledTimes(2);

      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      expect(client.setPusher).toHaveBeenCalled();
    });

    it('releases the one-time guard when register() itself rejects', async () => {
      const { svc } = setup();
      h.push.register.mockRejectedValueOnce(
        new Error('no google play services'),
      );

      await firstValueFrom(svc.register());

      expect(svc.registration()).toEqual({
        status: 'error',
        message: 'no google play services',
      });

      await firstValueFrom(svc.register());
      expect(h.push.register).toHaveBeenCalledTimes(2);
    });
  });

  it('restarts an in-progress OS-registration flow only through exact retry', async () => {
    const { svc } = setup();

    await firstValueFrom(svc.register());
    await firstValueFrom(svc.register());
    expect(h.push.register).toHaveBeenCalledOnce();

    await firstValueFrom(svc.retryRegistration());
    expect(h.push.requestPermissions).toHaveBeenCalledTimes(2);
    expect(h.push.register).toHaveBeenCalledTimes(2);
  });

  it('re-applies pushers for all accounts on a repeat register (new account)', async () => {
    const { svc, clients } = setup({ accounts: ['@me:hs'] });

    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();
    clients.get('@me:hs')!.setPusher.mockClear();

    // A second account joined; a repeat register() re-applies pushers for all.
    clients.set('@alt:hs', makeClient());
    await firstValueFrom(svc.register());
    await flush();

    expect(clients.get('@me:hs')!.setPusher).toHaveBeenCalled();
    expect(clients.get('@alt:hs')!.setPusher).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ trinity_user_id: 'tag-@alt:hs' }),
      }),
    );
  });

  it('falls back to the bundle id when the config omits appId', async () => {
    // `appId` is optional, so a config carrying only a gateway URL must still produce a
    // usable app id. Interpolating the missing field directly would send the literal
    // "undefined.ios" to the homeserver — a pusher no gateway could ever match.
    const { svc, clients } = setup({
      config: { gatewayUrl: 'https://push.example/_matrix/push/v1/notify' },
    });

    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    expect(clients.get('@me:hs')!.setPusher).toHaveBeenCalledWith(
      expect.objectContaining({ app_id: `${DEFAULT_APP_ID}.ios` }),
    );
    const [[sent]] = clients.get('@me:hs')!.setPusher.mock.calls;
    expect(sent.app_id).not.toContain('undefined');
  });

  it('registers every account with append:true so co-hosted accounts survive', async () => {
    // Regression guard. All accounts share one device token as the pushkey, and
    // `append` is what tells the homeserver to leave *other users'* pushers for that
    // key alone. With `append: false` two accounts on the same homeserver clobber
    // each other and only the last one registered still receives push — confirmed
    // against Synapse, where the earlier account's pusher count drops to 0.
    const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });

    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    for (const userId of ['@me:hs', '@alt:hs']) {
      expect(clients.get(userId)!.setPusher).toHaveBeenCalledWith(
        expect.objectContaining({ append: true, pushkey: 'TOKEN123' }),
      );
    }
  });

  it('opens the app when a notification is tapped', async () => {
    const { svc, activations } = setup();
    await firstValueFrom(svc.register());

    h.listeners['pushNotificationActionPerformed']({});

    await flush();
    expect(activations).toEqual([{}]);
  });

  it('switches to the tagged account and opens the room on tap', async () => {
    const { svc, activations } = setup({
      accounts: ['@me:hs', '@alt:hs'],
      active: '@me:hs',
    });
    await firstValueFrom(svc.register());

    h.listeners['pushNotificationActionPerformed']({
      notification: {
        data: {
          trinity_user_id: 'tag-@alt:hs',
          room_id: '!r:hs',
          event_id: '$event',
        },
      },
    });

    await flush();
    expect(activations).toEqual([
      { accountId: '@alt:hs', roomId: '!r:hs', eventId: '$event' },
    ]);
  });

  it('finds the account of a push by its tag alone', async () => {
    const { svc, activations } = setup({ accounts: ['@me:hs', '@alt:hs'] });
    await firstValueFrom(svc.register());

    for (const account of [
      { trinity_user_id: 'tag-@alt:hs' },
      { trinity_user_id: 'tag-@alt:hs', trinity_account_id: '@me:hs' },
      { trinity_user_id: '@alt:hs' },
      { trinity_user_id: 'tag-@gone:hs' },
      { trinity_account_id: '@alt:hs' },
      {},
    ]) {
      h.listeners['pushNotificationActionPerformed']({
        notification: { data: { ...account, room_id: '!r:hs' } },
      });
    }

    await flush();
    expect(activations).toEqual([
      { accountId: '@alt:hs', roomId: '!r:hs' },
      { accountId: '@alt:hs', roomId: '!r:hs' },
      {},
      {},
      {},
      {},
    ]);
  });

  it('names the tagged account of each tap in the order they came', async () => {
    const { svc, activations } = setup({ accounts: ['@me:hs', '@other:hs'] });
    await firstValueFrom(svc.register());

    for (const [trinity_user_id, room_id] of [
      ['tag-@other:hs', '!a:hs'],
      ['tag-@me:hs', '!b:hs'],
    ]) {
      h.listeners['pushNotificationActionPerformed']({
        notification: { data: { trinity_user_id, room_id } },
      });
    }

    await flush();
    expect(activations).toEqual([
      { accountId: '@other:hs', roomId: '!a:hs' },
      { accountId: '@me:hs', roomId: '!b:hs' },
    ]);
  });

  it('deletes every account pusher while session teardown owns the listeners', async () => {
    const { svc, clients, lifetime } = setup({
      accounts: ['@me:hs', '@alt:hs'],
    });
    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    await firstValueFrom(svc.unregister());

    for (const [, client] of clients) {
      expect(client.removePusher).toHaveBeenCalledWith(
        'TOKEN123',
        'dev.trinityproject.trinity.ios',
      );
    }
    expect(h.push.removeAllListeners).not.toHaveBeenCalled();
    expect(
      h.handles.every(({ remove }) => remove.mock.calls.length === 0),
    ).toBe(true);

    lifetime.unsubscribe();
    expect(
      h.handles.every(({ remove }) => remove.mock.calls.length === 1),
    ).toBe(true);
  });

  it('deletes only one account pusher on a per-account unregister', async () => {
    const { svc, clients } = setup({ accounts: ['@me:hs', '@alt:hs'] });
    await firstValueFrom(svc.register());
    h.listeners['registration']({ value: 'TOKEN123' });
    await flush();

    await firstValueFrom(svc.unregister('@alt:hs'));

    expect(clients.get('@alt:hs')!.removePusher).toHaveBeenCalledWith(
      'TOKEN123',
      'dev.trinityproject.trinity.ios',
    );
    expect(clients.get('@me:hs')!.removePusher).not.toHaveBeenCalled();
    // A single-account teardown must NOT detach the shared listeners.
    expect(h.push.removeAllListeners).not.toHaveBeenCalled();
  });

  describe('accounts on their way out', () => {
    const APP_ID = 'dev.trinityproject.trinity.ios';

    it('gives a replaced account no pusher when a token arrives before it is dropped', async () => {
      const { svc, clients } = setup({ accounts: ['@old:hs'] });
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      const old = clients.get('@old:hs')!;

      // A replacing sign-in: the new account is live before the old one is released.
      clients.set('@new:hs', makeClient());
      await firstValueFrom(svc.unregister());
      old.setPusher.mockClear();
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(old.setPusher).not.toHaveBeenCalled();
      expect((await old.getPushers()).pushers).toEqual([]);

      clients.delete('@old:hs');
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect(old.setPusher).not.toHaveBeenCalled();
      expect((await clients.get('@new:hs')!.getPushers()).pushers).toEqual([
        expect.objectContaining({ app_id: APP_ID, pushkey: 'TOKEN123' }),
      ]);
    });

    it('gives the live accounts their pushers back when the replacing sign-in is abandoned', async () => {
      const { svc, client } = setup({ accounts: ['@old:hs'] });
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      await firstValueFrom(svc.unregister());
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      expect((await client.getPushers()).pushers).toHaveLength(1);
    });

    it('keeps a signing-out account without a pusher when another account registers', async () => {
      const { svc, clients } = setup({ accounts: ['@a:hs', '@b:hs'] });
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      const leaving = clients.get('@a:hs')!;

      await firstValueFrom(svc.unregister('@a:hs'));
      leaving.setPusher.mockClear();
      // Another account becomes live before @a:hs is removed.
      clients.set('@c:hs', makeClient());
      await firstValueFrom(svc.register());
      await flush();

      expect(leaving.setPusher).not.toHaveBeenCalled();
      expect((await leaving.getPushers()).pushers).toEqual([]);
      expect(clients.get('@c:hs')!.setPusher).toHaveBeenCalledOnce();
    });

    it('removes a pusher that was still being set when the account signed out', async () => {
      const { svc, client } = setup({ accounts: ['@a:hs'] });
      await firstValueFrom(svc.register());
      const store = client.setPusher.getMockImplementation()!;
      let finishPost!: () => void;
      client.setPusher.mockImplementationOnce(async (pusher) => {
        await new Promise<void>((resolve) => (finishPost = resolve));
        return store(pusher);
      });
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      const signedOut = firstValueFrom(svc.unregister('@a:hs'));
      await flush();
      finishPost();
      await signedOut;

      expect((await client.getPushers()).pushers).toEqual([]);
    });
  });

  describe('accounts that become live after the token arrived', () => {
    it('sets and reads back only the new account pusher', async () => {
      const { svc, clients } = setup({ accounts: ['@a:hs'] });
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      const first = clients.get('@a:hs')!;
      first.setPusher.mockClear();
      first.getPushers.mockClear();

      clients.set('@b:hs', makeClient());
      await firstValueFrom(svc.registerNewAccounts());
      await firstValueFrom(svc.registerNewAccounts());

      expect(first.setPusher).not.toHaveBeenCalled();
      expect(first.getPushers).not.toHaveBeenCalled();
      expect(clients.get('@b:hs')!.setPusher).toHaveBeenCalledOnce();
      expect(clients.get('@b:hs')!.getPushers).toHaveBeenCalledOnce();
      expect(svc.registration()).toMatchObject({
        status: 'applied',
        accounts: 2,
      });
    });

    it('sets every pusher again when the device token changes', async () => {
      const { svc, client } = setup({ accounts: ['@a:hs'] });
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();

      h.listeners['registration']({ value: 'TOKEN456' });
      await flush();

      expect(client.setPusher).toHaveBeenLastCalledWith(
        expect.objectContaining({ pushkey: 'TOKEN456' }),
      );
    });

    it('tries an account again after its homeserver refused the pusher', async () => {
      const { svc, client } = setup({ accounts: ['@a:hs'] });
      client.setPusher.mockRejectedValueOnce(new Error('offline'));
      await firstValueFrom(svc.register());
      h.listeners['registration']({ value: 'TOKEN123' });
      await flush();
      expect(svc.registration().status).toBe('error');

      await firstValueFrom(svc.registerNewAccounts());

      expect(svc.registration().status).toBe('applied');
    });

    it('does not ask for permission again after the user denied it', async () => {
      h.state.permission = 'denied';
      const { svc, clients } = setup({ accounts: ['@a:hs'] });
      await firstValueFrom(svc.register());
      expect(h.push.requestPermissions).toHaveBeenCalledOnce();

      clients.set('@b:hs', makeClient());
      await firstValueFrom(svc.registerNewAccounts());

      expect(h.push.requestPermissions).toHaveBeenCalledOnce();
      expect(svc.runtimeStatus().code).toBe('push-permission-disabled');
    });
  });
});
