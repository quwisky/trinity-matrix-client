import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(join(__dirname, 'push-worker.js'), 'utf8');

const CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

interface PushEventStub {
  readonly data: { json(): unknown } | null;
  readonly stopImmediatePropagation: ReturnType<typeof vi.fn>;
  waitUntil(work: Promise<void>): void;
}

/** Runs the worker script against a fake worker scope and returns what it touched. */
function load(
  options: {
    readonly visible?: boolean;
    readonly settings?: Record<string, unknown>;
    readonly userAgent?: string;
    /** Notifications already showing for this registration. */
    readonly showing?: readonly Record<string, unknown>[];
  } = {},
) {
  const listeners = new Map<string, (event: PushEventStub) => void>();
  const showNotification = vi.fn(async () => undefined);
  const order: string[] = [];
  const scope = {
    addEventListener: (
      type: string,
      listener: (event: PushEventStub) => void,
    ) => {
      order.push(`listen:${type}`);
      listeners.set(type, listener);
    },
    clients: {
      matchAll: vi.fn(async () =>
        options.visible === undefined
          ? []
          : [{ visibilityState: options.visible ? 'visible' : 'hidden' }],
      ),
    },
    registration: {
      showNotification,
      getNotifications: vi.fn(async () => options.showing ?? []),
    },
    navigator: { userAgent: options.userAgent ?? CHROME },
    fetch: vi.fn(),
  };
  const caches = {
    open: vi.fn(async () => ({
      match: async () =>
        options.settings ? { json: async () => options.settings } : undefined,
    })),
  };
  const importScripts = vi.fn((url: string) => order.push(`import:${url}`));
  new Function('self', 'caches', 'importScripts', SOURCE)(
    scope,
    caches,
    importScripts,
  );

  async function push(data: PushEventStub['data']): Promise<PushEventStub> {
    let work: Promise<void> = Promise.resolve();
    const event: PushEventStub = {
      data,
      stopImmediatePropagation: vi.fn(),
      waitUntil: (promise) => (work = promise),
    };
    listeners.get('push')?.(event);
    await work;
    return event;
  }
  const json = (value: unknown) => ({ json: () => value });
  return { scope, listeners, order, showNotification, push, json };
}

describe('push-worker', () => {
  it('adds its push listener before importing the Angular worker', () => {
    const { order, listeners } = load();
    expect(order).toEqual(['listen:push', 'import:./ngsw-worker.js']);
    // The click is Angular's: it reads data.onActionClick.
    expect([...listeners.keys()]).toEqual(['push']);
  });

  it('shows a generic notification that carries ids and no content', async () => {
    const { push, json, showNotification, scope } = load();
    const event = await push(
      json({
        room_id: '!room:example.org',
        event_id: '$event',
        trinity_user_id: 'sign-in 1',
        unread: 3,
        // A gateway that sent content anyway: none of it may be shown or kept.
        sender_display_name: 'Bob',
        room_name: 'Secret plans',
        content: { body: 'the text' },
        notification: { title: 'Bob', body: 'the text' },
      }),
    );

    expect(event.stopImmediatePropagation).toHaveBeenCalled();
    expect(showNotification).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith('New message', {
      body: '3 unread',
      icon: 'assets/icon/icon-192.png',
      tag: 'trinity-web-push',
      renotify: true,
      data: {
        pushTag: 'sign-in 1',
        roomId: '!room:example.org',
        eventId: '$event',
        onActionClick: {
          default: {
            operation: 'focusLastFocusedOrOpen',
            url: `rooms/${encodeRoomSegment('!room:example.org')}?push=sign-in%201`,
          },
        },
      },
    });
    expect(JSON.stringify(showNotification.mock.calls)).not.toMatch(
      /Bob|Secret plans|the text/,
    );
    expect(scope.fetch).not.toHaveBeenCalled();
  });

  it('only opens the app for a push that names no account', async () => {
    const { push, json, showNotification } = load();
    await push(json({ room_id: '!room:example.org', event_id: '$event' }));
    expect(showNotification).toHaveBeenCalledWith(
      'New message',
      expect.objectContaining({
        data: {
          onActionClick: {
            default: { operation: 'focusLastFocusedOrOpen', url: '' },
          },
        },
      }),
    );
  });

  it('uses the strings the page stored', async () => {
    const { push, json, showNotification } = load({
      settings: { title: 'Új üzenet', unread: '{count} olvasatlan' },
    });
    await push(json({ unread: 2 }));
    expect(showNotification).toHaveBeenCalledWith(
      'Új üzenet',
      expect.objectContaining({ body: '2 olvasatlan' }),
    );
  });

  it.each([null, { json: () => 'text' }, { json: () => ({ room_id: 7 }) }])(
    'still notifies, opening the app itself, for a payload it cannot use (%#)',
    async (data) => {
      const { push, showNotification } = load({ visible: false });
      await push(data);
      expect(showNotification).toHaveBeenCalledWith('New message', {
        icon: 'assets/icon/icon-192.png',
        tag: 'trinity-web-push',
        renotify: true,
        data: {
          onActionClick: {
            default: { operation: 'focusLastFocusedOrOpen', url: '' },
          },
        },
      });
    },
  );

  it('still notifies when the payload is not JSON', async () => {
    const { push, showNotification } = load();
    await push({
      json: () => {
        throw new SyntaxError('bad');
      },
    });
    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('shows nothing while a window is visible, which notifies by itself', async () => {
    const { push, json, showNotification } = load({ visible: true });
    await push(json({ room_id: '!room:example.org', unread: 1 }));
    expect(showNotification).not.toHaveBeenCalled();
  });

  it('notifies beside a visible window on WebKit, which allows no silent push', async () => {
    const { push, json, showNotification } = load({
      visible: true,
      userAgent: SAFARI,
    });
    await push(json({ unread: 1 }));
    expect(showNotification).toHaveBeenCalledWith(
      'New message',
      expect.objectContaining({ tag: 'trinity-web-push' }),
    );
  });

  describe('when a hidden window already notified for the event', () => {
    const own = {
      title: 'Bob',
      body: 'hello',
      icon: '',
      tag: 'room-1',
      data: { accountId: '@a:hs', roomId: '!room:hs', eventId: '$event' },
    };

    it('shows that notification again in place, silently, and no generic one', async () => {
      const { push, json, showNotification } = load({
        visible: false,
        showing: [own],
      });
      await push(json({ room_id: '!room:hs', event_id: '$event', unread: 2 }));
      expect(showNotification).toHaveBeenCalledTimes(1);
      expect(showNotification).toHaveBeenCalledWith('Bob', {
        body: 'hello',
        icon: '',
        tag: 'room-1',
        data: own.data,
        renotify: false,
        silent: true,
      });
    });

    it.each([
      ['another event', [own], '$other'],
      [
        'its own earlier notification',
        [{ ...own, tag: 'trinity-web-push' }],
        '$event',
      ],
      [
        'a notification without a tag, which cannot be replaced',
        [{ ...own, tag: '' }],
        '$event',
      ],
    ])('shows the generic one beside %s', async (_name, showing, eventId) => {
      const { push, json, showNotification } = load({
        visible: false,
        showing,
      });
      await push(json({ room_id: '!room:hs', event_id: eventId }));
      expect(showNotification).toHaveBeenCalledWith(
        'New message',
        expect.objectContaining({ tag: 'trinity-web-push' }),
      );
    });

    it('shows the generic one for a push without an event id', async () => {
      const { push, json, showNotification } = load({ showing: [own] });
      await push(json({ unread: 4 }));
      expect(showNotification).toHaveBeenCalledWith(
        'New message',
        expect.objectContaining({ body: '4 unread' }),
      );
    });
  });
});
