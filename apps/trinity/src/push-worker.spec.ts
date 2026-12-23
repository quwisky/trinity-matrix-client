import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { describe, expect, it, vi } from 'vitest';

const SOURCE = readFileSync(join(__dirname, 'push-worker.js'), 'utf8');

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
    registration: { showNotification },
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
        trinity_user_id: '@alice:example.org',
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
        accountId: '@alice:example.org',
        roomId: '!room:example.org',
        eventId: '$event',
        onActionClick: {
          default: {
            operation: 'focusLastFocusedOrOpen',
            url: `rooms/${encodeRoomSegment('!room:example.org')}`,
          },
        },
      },
    });
    expect(JSON.stringify(showNotification.mock.calls)).not.toMatch(
      /Bob|Secret plans|the text/,
    );
    expect(scope.fetch).not.toHaveBeenCalled();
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

  it('notifies beside a visible window where the page asked for it (WebKit)', async () => {
    const { push, json, showNotification } = load({
      visible: true,
      settings: { alwaysShow: true },
    });
    await push(json({ unread: 1 }));
    expect(showNotification).toHaveBeenCalledTimes(1);
  });
});
