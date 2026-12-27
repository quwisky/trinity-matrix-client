import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL_IDENTITY, type ChannelIdentity } from './release-channel';

const mocks = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  class FakeNotification {
    static supported = true;
    static mode: 'show' | 'fail' | 'throw' | 'construct' | 'pending' = 'show';
    static instances: FakeNotification[] = [];
    static readonly removeAll = vi.fn();
    readonly listeners = new Map<string, Set<Listener>>();
    readonly close = vi.fn();

    constructor(readonly options: Record<string, unknown>) {
      if (FakeNotification.mode === 'construct') {
        throw new Error('native constructor details');
      }
      FakeNotification.instances.push(this);
    }

    static isSupported(): boolean {
      return FakeNotification.supported;
    }

    on(event: string, listener: Listener): this {
      const listeners = this.listeners.get(event) ?? new Set<Listener>();
      listeners.add(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    once(event: string, listener: Listener): this {
      const once = (...args: unknown[]): void => {
        this.removeListener(event, once);
        listener(...args);
      };
      return this.on(event, once);
    }

    removeListener(event: string, listener: Listener): this {
      this.listeners.get(event)?.delete(listener);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of [...(this.listeners.get(event) ?? [])]) {
        listener(...args);
      }
    }

    show(): void {
      if (FakeNotification.mode === 'throw') throw new Error('native details');
      if (FakeNotification.mode === 'fail') {
        this.emit('failed', {}, 'native details');
      } else if (FakeNotification.mode === 'show') {
        this.emit('show');
      }
    }
  }

  return {
    FakeNotification,
    handlers: new Map<
      string,
      (event: { sender: unknown }, raw: unknown) => unknown
    >(),
    mainWindow: {
      current: null as {
        webContents: { send: ReturnType<typeof vi.fn> };
      } | null,
    },
    focusMainWindow: vi.fn(),
    iconPaths: [] as string[],
    identity: { current: undefined as ChannelIdentity | undefined },
  };
});

vi.mock('electron', () => ({
  app: { getLocale: () => 'en-US' },
  Notification: mocks.FakeNotification,
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: { sender: unknown }, raw: unknown) => unknown,
    ) => mocks.handlers.set(channel, handler),
  },
}));
vi.mock('./icons', () => ({
  appIconImage: () => (mocks.iconPaths.length ? { icon: true } : undefined),
}));
vi.mock('./window', () => ({
  focusMainWindow: mocks.focusMainWindow,
  getMainWindow: () => mocks.mainWindow.current,
}));
vi.mock('./app-identity', () => ({
  appIdentity: () => mocks.identity.current,
}));

import {
  NOTIFICATION_CLICK_CHANNEL,
  SHOW_NOTIFICATION_CHANNEL,
  WITHDRAW_NOTIFICATIONS_CHANNEL,
  maybeSendStartupTestNotification,
  registerNotificationIpc,
} from './notifications';

const destination = {
  accountId: '@me:example.org',
  roomId: '!room:example.org',
  eventId: '$event',
} as const;

describe('notification-presentation IPC', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.FakeNotification.instances = [];
    mocks.FakeNotification.supported = true;
    mocks.FakeNotification.mode = 'show';
    mocks.focusMainWindow.mockClear();
    mocks.mainWindow.current = { webContents: { send: vi.fn() } };
    mocks.identity.current = CHANNEL_IDENTITY.stable;
    registerNotificationIpc();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function present(
    payload: unknown,
    sender: unknown = mocks.mainWindow.current?.webContents,
  ): Promise<unknown> {
    return await mocks.handlers.get(SHOW_NOTIFICATION_CHANNEL)?.(
      { sender },
      payload,
    );
  }

  it('returns completed only after the OS reports the notification shown', async () => {
    await expect(
      present({ title: 'Alice', body: 'Hello', destination, silent: true }),
    ).resolves.toEqual({ kind: 'completed' });
    expect(mocks.FakeNotification.instances[0].options).toMatchObject({
      title: 'Alice',
      body: 'Hello',
      silent: true,
    });
  });

  it('returns explicit unavailable and secret-safe failure outcomes', async () => {
    mocks.FakeNotification.supported = false;
    await expect(
      present({ title: 'Alice', body: 'Hello', destination }),
    ).resolves.toEqual({ kind: 'unavailable', reason: 'not-supported' });

    mocks.FakeNotification.supported = true;
    mocks.FakeNotification.mode = 'fail';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await present({
      title: 'Alice',
      body: 'Hello',
      destination,
    });
    expect(result).toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-host-failed' },
    });
    expect(JSON.stringify(result)).not.toContain('native details');
  });

  it.each(['construct', 'throw'] as const)(
    'maps a synchronous %s failure to a secret-safe typed outcome',
    async (mode) => {
      mocks.FakeNotification.mode = mode;

      const result = await present({
        title: 'Alice',
        body: 'Hello',
        destination,
      });

      expect(result).toEqual({
        kind: 'rejected',
        diagnostic: { code: 'notification-host-failed' },
      });
      expect(JSON.stringify(result)).not.toContain('native');
    },
  );

  it('returns a typed timeout when the OS never acknowledges presentation', async () => {
    vi.useFakeTimers();
    mocks.FakeNotification.mode = 'pending';

    const result = present({ title: 'Alice', body: 'Hello', destination });
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(result).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-host-timeout' },
    });
  });

  it('completes a notification that a newer one for the same room replaced before it showed', async () => {
    vi.useFakeTimers();
    mocks.FakeNotification.mode = 'pending';
    const tag = '@me:example.org|!room:example.org';

    const first = present({ title: 'Alice', body: 'One', destination, tag });
    const second = present({ title: 'Alice', body: 'Two', destination, tag });
    expect(mocks.FakeNotification.instances[0].close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(first).resolves.toEqual({ kind: 'completed' });
    await expect(second).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'notification-host-timeout' },
    });
  });

  describe('withdrawing', () => {
    const withdraw = (
      accountId: unknown,
      sender: unknown = mocks.mainWindow.current?.webContents,
    ) =>
      mocks.handlers.get(WITHDRAW_NOTIFICATIONS_CHANNEL)?.(
        { sender },
        accountId,
      );
    const closed = () =>
      mocks.FakeNotification.instances.map(
        (shown) => shown.close.mock.calls.length,
      );

    beforeEach(async () => {
      withdraw(undefined);
      mocks.FakeNotification.instances = [];
      for (const accountId of ['@me:example.org', '@other:example.org']) {
        await present({
          title: 'Alice',
          body: 'Hi',
          tag: accountId,
          destination: { ...destination, accountId },
        });
      }
    });

    it("closes one account's notifications, also those Windows moved to the Action Center", () => {
      mocks.FakeNotification.instances[0].emit('close', { reason: 'timedOut' });
      expect(withdraw('@me:example.org')).toEqual({ kind: 'completed' });
      expect(closed()).toEqual([1, 0]);
    });

    it('closes every notification when no account is named', () => {
      expect(withdraw(undefined)).toEqual({ kind: 'completed' });
      expect(closed()).toEqual([1, 1]);
    });

    it('refuses a foreign sender and an account that is no string', () => {
      expect(withdraw('@me:example.org', { id: 99 })).toMatchObject({
        kind: 'rejected',
      });
      expect(withdraw({})).toMatchObject({ kind: 'rejected' });
      expect(closed()).toEqual([0, 0]);
    });
  });

  it('rejects foreign senders and malformed payloads before native access', async () => {
    await expect(
      present({ title: 'Alice', body: 'Hello', destination }, { id: 99 }),
    ).resolves.toEqual({
      kind: 'rejected',
      diagnostic: { code: 'sender-rejected' },
    });
    await expect(present({ title: 'Alice', destination: {} })).resolves.toEqual(
      {
        kind: 'rejected',
        diagnostic: { code: 'invalid-notification-payload' },
      },
    );
    expect(mocks.FakeNotification.instances).toHaveLength(0);
  });

  it('forwards a typed activation after focusing the main window', async () => {
    await present({ title: 'Alice', body: 'Hello', destination });
    mocks.FakeNotification.instances[0].emit('click');

    expect(mocks.focusMainWindow).toHaveBeenCalledOnce();
    expect(
      mocks.mainWindow.current?.webContents.send,
    ).toHaveBeenCalledExactlyOnceWith(NOTIFICATION_CLICK_CHANNEL, destination);
  });

  it.each([
    ['linux', 'List&lt;String&gt; &amp; &lt;b&gt;more&lt;/b&gt;'],
    ['darwin', 'List<String> & <b>more</b>'],
    ['win32', 'List<String> & <b>more</b>'],
  ])('shows the message text literally on %s', async (host, body) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: host });
    try {
      await present({
        title: 'Alice & Bob',
        body: 'List<String> & <b>more</b>',
        destination,
      });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
    expect(mocks.FakeNotification.instances[0].options).toMatchObject({
      title: 'Alice & Bob',
      body,
    });
  });

  it('adds the colored icon only on Linux; macOS and Windows already show the app icon', async () => {
    const platform = process.platform;
    mocks.iconPaths = ['/res/notificationIcon.png'];
    try {
      for (const [host, hasIcon] of [
        ['linux', true],
        ['darwin', false],
        ['win32', false],
      ] as const) {
        Object.defineProperty(process, 'platform', { value: host });
        vi.resetModules();
        mocks.handlers.clear();
        mocks.FakeNotification.instances = [];
        (await import('./notifications')).registerNotificationIpc();
        await present({ title: 'Alice', body: 'Hi', destination });
        expect(
          'icon' in mocks.FakeNotification.instances[0].options,
          host,
        ).toBe(hasIcon);
      }
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      mocks.iconPaths = [];
    }
  });

  it.each(['stable', 'next'] as const)(
    "titles a body-only notification with the %s app's name",
    async (channel) => {
      mocks.identity.current = CHANNEL_IDENTITY[channel];
      await present({ title: '', body: 'Hello', destination });
      expect(mocks.FakeNotification.instances[0].options['title']).toBe(
        CHANNEL_IDENTITY[channel].productName,
      );
    },
  );

  it.each(['stable', 'next'] as const)(
    "titles the startup test notification with the %s app's name",
    (channel) => {
      mocks.identity.current = CHANNEL_IDENTITY[channel];
      vi.useFakeTimers();
      vi.stubEnv('TRINITY_NOTIFY_TEST', '1');
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      try {
        maybeSendStartupTestNotification();
        vi.runAllTimers();
      } finally {
        vi.unstubAllEnvs();
      }
      expect(mocks.FakeNotification.instances[0].options['title']).toBe(
        CHANNEL_IDENTITY[channel].productName,
      );
    },
  );
});
