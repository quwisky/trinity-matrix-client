import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  WebPushSubscriptionService,
  type WebPushSubscription,
  type WebPushSupport,
} from '@trinity/platform-native';
import { NEVER, firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PUSH_CONFIG, type PushConfig } from './push-config';
import { WebPushService } from './web-push.service';

const CONFIG: PushConfig = {
  gatewayUrl: 'https://push.example/_matrix/push/v1/notify',
  vapidPublicKey: 'BPublicKey',
};
const APP_ID = 'dev.trinityproject.trinity.web';
const FIRST: WebPushSubscription = {
  endpoint: 'https://push.browser.example/send/1',
  p256dh: 'key-1',
  auth: 'auth-1',
};
const ROTATED: WebPushSubscription = {
  endpoint: 'https://push.browser.example/send/2',
  p256dh: 'key-2',
  auth: 'auth-2',
};

function makeClient() {
  return {
    getDeviceId: vi.fn(() => 'DEV1'),
    setPusher: vi.fn(async (_pusher: unknown) => ({})),
    removePusher: vi.fn(async (_pushkey: string, _appId: string) => ({})),
  };
}

function setup(
  opts: {
    config?: PushConfig | null;
    support?: WebPushSupport;
    accounts?: string[];
    /** The pushkey a previous session stored: Web Push was left switched on. */
    stored?: string;
    permission?: NotificationPermission;
    subscription?: WebPushSubscription | null;
  } = {},
) {
  const ids = opts.accounts ?? ['@me:hs'];
  const clients = new Map(ids.map((id) => [id, makeClient()]));
  const accountIds = signal<readonly string[]>(ids);
  /** Push tags that differ from `tag-<user ID>`, as after a new sign-in. */
  const tags = new Map<string, string>();
  let stored: string | null = opts.stored ?? null;
  const browser = {
    support: vi.fn((): WebPushSupport => opts.support ?? 'supported'),
    permission: vi.fn(() => opts.permission ?? 'granted'),
    subscribe: vi.fn((_key: string) =>
      of('subscription' in opts ? (opts.subscription ?? null) : FIRST),
    ),
    unsubscribe: vi.fn(() => of(undefined)),
    storedPushkey: vi.fn(() => stored),
    storePushkey: vi.fn((pushkey: string | null) => {
      stored = pushkey;
    }),
    writeWorkerSettings: vi.fn(() => of(undefined)),
    clearShownWhileVisible: vi.fn(() => NEVER),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MatrixClientService,
        useValue: {
          accountIds: accountIds.asReadonly(),
          all: () =>
            [...clients.entries()]
              .filter(([userId]) => accountIds().includes(userId))
              .map(([userId, client]) => ({ userId, client })),
          clientFor: (id: string) => clients.get(id) ?? null,
          pushTag: (id: string) => tags.get(id) ?? `tag-${id}`,
        },
      },
      { provide: WebPushSubscriptionService, useValue: browser },
      {
        provide: PUSH_CONFIG,
        useValue: 'config' in opts ? opts.config : CONFIG,
      },
    ],
  });
  const svc = TestBed.inject(WebPushService);
  /** Start the session lifetime and let its first round finish. */
  const start = async () => {
    const lifetime = svc.run().subscribe();
    await settle();
    return lifetime;
  };
  return {
    svc,
    browser,
    clients,
    client: clients.get(ids[0])!,
    accountIds,
    tags,
    stored: () => stored,
    start,
  };
}

async function settle(): Promise<void> {
  TestBed.tick();
  await new Promise((resolve) => setTimeout(resolve));
}

describe('WebPushService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  describe('when the build has no VAPID key', () => {
    it('is unavailable and does nothing', async () => {
      const { svc, browser, client, start } = setup({
        config: { gatewayUrl: CONFIG.gatewayUrl },
      });

      expect(svc.availability).toBe('unavailable');
      expect(svc.state()).toBe('off');
      await start();
      await firstValueFrom(svc.enable());

      expect(browser.support).not.toHaveBeenCalled();
      expect(browser.subscribe).not.toHaveBeenCalled();
      expect(client.setPusher).not.toHaveBeenCalled();
      expect(svc.state()).toBe('off');
    });

    it('is unavailable without any push configuration', () => {
      expect(setup({ config: null }).svc.availability).toBe('unavailable');
    });
  });

  it.each([
    ['unsupported', 'unavailable'],
    ['needs-install', 'needs-install'],
    ['supported', 'available'],
  ] as const)('maps a %s browser to %s', (support, availability) => {
    expect(setup({ support }).svc.availability).toBe(availability);
  });

  describe('enable', () => {
    it('subscribes and registers a Sygnal-style pusher on every account', async () => {
      const { svc, browser, clients, stored } = setup({
        accounts: ['@me:hs', '@other:hs'],
      });

      await firstValueFrom(svc.enable());

      expect(browser.subscribe).toHaveBeenCalledWith('BPublicKey');
      for (const [userId, client] of clients) {
        expect(client.setPusher).toHaveBeenCalledWith({
          app_id: APP_ID,
          pushkey: 'key-1',
          kind: 'http',
          app_display_name: 'Trinity Chat',
          device_display_name: 'DEV1',
          lang: 'en',
          append: true,
          data: {
            url: CONFIG.gatewayUrl,
            format: 'event_id_only',
            endpoint: FIRST.endpoint,
            auth: 'auth-1',
            events_only: true,
            default_payload: { trinity_user_id: `tag-${userId}` },
          },
        });
      }
      expect(stored()).toBe('key-1');
      expect(svc.state()).toBe('on');
      expect(browser.writeWorkerSettings).toHaveBeenCalled();
    });

    it('stays off, without calling it blocked, when the prompt is dismissed', async () => {
      const { svc, client } = setup({
        subscription: null,
        permission: 'default',
      });

      await firstValueFrom(svc.enable());

      expect(svc.state()).toBe('off');
      expect(client.setPusher).not.toHaveBeenCalled();
    });

    it('reports a refused permission and registers nothing', async () => {
      const { svc, client, stored } = setup({
        subscription: null,
        permission: 'denied',
      });

      await firstValueFrom(svc.enable());

      expect(svc.state()).toBe('denied');
      expect(client.setPusher).not.toHaveBeenCalled();
      expect(stored()).toBeNull();
    });

    it('errors and stays off when a homeserver refuses the pusher', async () => {
      const { svc, browser, client, stored } = setup();
      client.setPusher.mockRejectedValueOnce(new Error('M_FORBIDDEN'));

      await expect(firstValueFrom(svc.enable())).rejects.toThrow('M_FORBIDDEN');

      expect(svc.state()).toBe('off');
      expect(stored()).toBeNull();
      expect(browser.unsubscribe).toHaveBeenCalled();
    });
  });

  describe('while switched on', () => {
    it('reads as on from the start and re-applies the pusher', async () => {
      const { svc, client, start } = setup({ stored: 'key-1' });

      expect(svc.state()).toBe('on');
      await start();

      expect(client.setPusher).toHaveBeenCalledTimes(1);
      expect(client.removePusher).not.toHaveBeenCalled();
    });

    it('moves the pusher when the browser replaced the subscription', async () => {
      const { client, stored, start } = setup({
        stored: 'key-1',
        subscription: ROTATED,
      });

      await start();

      expect(client.removePusher).toHaveBeenCalledWith('key-1', APP_ID);
      expect(client.setPusher).toHaveBeenCalledWith(
        expect.objectContaining({
          pushkey: 'key-2',
          data: expect.objectContaining({
            endpoint: ROTATED.endpoint,
            auth: 'auth-2',
          }),
        }),
      );
      expect(stored()).toBe('key-2');
    });

    it('gives an account added later its pusher, once', async () => {
      const { clients, accountIds, start } = setup({
        stored: 'key-1',
        accounts: ['@me:hs'],
      });
      clients.set('@new:hs', makeClient());
      await start();

      accountIds.set(['@me:hs', '@new:hs']);
      await settle();

      expect(clients.get('@new:hs')!.setPusher).toHaveBeenCalledTimes(1);
      expect(clients.get('@me:hs')!.setPusher).toHaveBeenCalledTimes(1);
    });

    it('names the new sign-in once an account signed in again', async () => {
      const { clients, accountIds, tags, start } = setup({ stored: 'key-1' });
      await start();

      const renewed = makeClient();
      clients.set('@me:hs', renewed);
      tags.set('@me:hs', 'second-sign-in');
      accountIds.set(['@me:hs']);
      await settle();

      expect(renewed.setPusher).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          pushkey: 'key-1',
          data: expect.objectContaining({
            default_payload: { trinity_user_id: 'second-sign-in' },
          }),
        }),
      );
    });

    it('switches off without prompting when permission was withdrawn', async () => {
      const { svc, browser, client, stored, start } = setup({
        stored: 'key-1',
        permission: 'denied',
      });

      await start();

      expect(browser.subscribe).not.toHaveBeenCalled();
      expect(client.removePusher).toHaveBeenCalledWith('key-1', APP_ID);
      expect(stored()).toBeNull();
      expect(svc.state()).toBe('denied');
    });

    it('stays on when the homeserver cannot be reached', async () => {
      const { svc, client, stored, start } = setup({ stored: 'key-1' });
      client.setPusher.mockRejectedValueOnce(new Error('offline'));

      await start();

      expect(svc.state()).toBe('on');
      expect(stored()).toBe('key-1');
    });

    it('does nothing at start while switched off', async () => {
      const { browser, client, start } = setup();

      await start();

      expect(browser.subscribe).not.toHaveBeenCalled();
      expect(client.setPusher).not.toHaveBeenCalled();
    });
  });

  describe('removal', () => {
    it('removes only the pusher of the account that signs out', async () => {
      const { svc, browser, clients, accountIds, stored } = setup({
        stored: 'key-1',
        accounts: ['@me:hs', '@other:hs'],
      });

      await firstValueFrom(svc.unregister('@me:hs'));

      expect(clients.get('@me:hs')!.removePusher).toHaveBeenCalledWith(
        'key-1',
        APP_ID,
      );
      expect(clients.get('@other:hs')!.removePusher).not.toHaveBeenCalled();
      expect(browser.unsubscribe).not.toHaveBeenCalled();
      expect(stored()).toBe('key-1');

      // Its client is still live for a moment: it must not get the pusher back.
      const lifetime = svc.run().subscribe();
      accountIds.set(['@other:hs', '@me:hs']);
      await settle();
      expect(clients.get('@me:hs')!.setPusher).not.toHaveBeenCalled();
      lifetime.unsubscribe();
    });

    it.each([
      ['a full sign-out', (svc: WebPushService) => svc.unregister()],
      ['switching it off', (svc: WebPushService) => svc.disable()],
    ])('removes every pusher and unsubscribes on %s', async (_name, act) => {
      const { svc, browser, clients, stored } = setup({
        stored: 'key-1',
        accounts: ['@me:hs', '@other:hs'],
      });

      await firstValueFrom(act(svc));

      for (const client of clients.values()) {
        expect(client.removePusher).toHaveBeenCalledWith('key-1', APP_ID);
      }
      expect(browser.unsubscribe).toHaveBeenCalled();
      expect(stored()).toBeNull();
      expect(svc.state()).toBe('off');
    });

    it('leaves the browser alone on a sign-out while switched off', async () => {
      const { svc, browser, client } = setup();

      await firstValueFrom(svc.unregister());

      expect(client.removePusher).not.toHaveBeenCalled();
      expect(browser.unsubscribe).not.toHaveBeenCalled();
    });
  });

  it('keeps the worker notification cleared for the session lifetime', async () => {
    const { browser, start } = setup();
    const lifetime = await start();

    expect(browser.clearShownWhileVisible).toHaveBeenCalledTimes(1);
    lifetime.unsubscribe();
  });

  describe('when a later deployment has no VAPID key', () => {
    it('removes the pushers and the subscription an earlier one left', async () => {
      const { svc, browser, clients, stored, start } = setup({
        config: { gatewayUrl: CONFIG.gatewayUrl },
        stored: 'key-1',
        accounts: ['@me:hs', '@other:hs'],
      });

      await start();

      for (const client of clients.values()) {
        expect(client.removePusher).toHaveBeenCalledWith('key-1', APP_ID);
        expect(client.setPusher).not.toHaveBeenCalled();
      }
      expect(browser.subscribe).not.toHaveBeenCalled();
      expect(browser.unsubscribe).toHaveBeenCalled();
      expect(stored()).toBeNull();
      expect(svc.state()).toBe('off');
      expect(browser.clearShownWhileVisible).not.toHaveBeenCalled();
    });

    it('does nothing when nothing was left', async () => {
      const { browser, client, start } = setup({
        config: { gatewayUrl: CONFIG.gatewayUrl },
      });

      await start();

      expect(browser.storedPushkey).toHaveBeenCalled();
      expect(client.removePusher).not.toHaveBeenCalled();
      expect(browser.unsubscribe).not.toHaveBeenCalled();
    });
  });
});
