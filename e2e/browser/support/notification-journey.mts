import { type APIRequestContext, type Page } from '../../fixtures.mts';
import { type ApiUser } from '../../support/account.mts';

/** Have the sender post one live message via the CS API; returns its event id.
 * Unlike `postMessage` in multi-account-journey.mts, which returns void. */
export async function postMessageForId(
  request: APIRequestContext,
  hs: string,
  sender: ApiUser,
  roomId: string,
  txnId: string,
  body: string,
): Promise<string> {
  const response = await request.put(
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
    { headers: sender.headers, data: { msgtype: 'm.text', body } },
  );
  const json = await response.json();
  return json.event_id as string;
}

/**
 * Recorder for both Web Notification delivery paths NotificationService can
 * take (see notification.service.ts `show()`):
 *
 *  - the renderer `new Notification(title, options)` constructor (desktop
 *    browsers, and this app in the e2e build — the service worker is only
 *    `enabled` on a *production* build, and e2e serves the `development`
 *    config, so no SW ever controls the page here); and
 *  - `navigator.serviceWorker.ready.then(reg => reg.showNotification(...))`
 *    (taken instead when a SW *does* control the page).
 *
 * Every call, from either path, is appended to `window.__notifications` as
 * `{ title, options }`. Installed with `page.addInitScript` (later navigations,
 * including the /login → /rooms redirect) and `page.evaluate` (the current page).
 *
 * Unlike `installNotificationRecorder` in multi-account-journey.mts, it also
 * keeps each `Notification` instance (so tests can read `onclick`), installs on
 * the live page as well, and is safe to call twice.
 */
export async function installLiveNotificationRecorder(
  page: Page,
): Promise<void> {
  function install(): void {
    const w = window as typeof window & {
      __notifications: Array<{
        title: string;
        options: unknown;
        instance?: { onclick: (() => void) | null };
      }>;
      __notificationRecorderInstalled?: boolean;
    };
    if (w.__notificationRecorderInstalled) return;
    w.__notifications = [];

    w.__notificationRecorderInstalled = true;
    class RecordingNotification {
      static permission = 'granted';
      static requestPermission = async (): Promise<string> => 'granted';
      onclick: (() => void) | null = null;
      constructor(title: string, options?: unknown) {
        w.__notifications.push({ title, options, instance: this });
      }
      close(): void {
        /* no-op */
      }
    }
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: RecordingNotification,
    });

    // Neutralize the service-worker path so the constructor above is always the
    // one taken, AND record through it too in case a SW ever does control the
    // page (belt and braces — e2e's development build never registers one).
    if (
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator &&
      navigator.serviceWorker
    ) {
      try {
        Object.defineProperty(navigator.serviceWorker, 'controller', {
          configurable: true,
          get: () => null,
        });
      } catch {
        /* some engines make `controller` non-configurable — ignore */
      }
      void navigator.serviceWorker.ready
        .then((registration) => {
          const original = registration.showNotification?.bind(registration);
          registration.showNotification = ((
            title: string,
            options?: unknown,
          ) => {
            w.__notifications.push({ title, options });
            return original
              ? original(title, options as NotificationOptions)
              : Promise.resolve();
          }) as typeof registration.showNotification;
        })
        .catch(() => {
          /* no SW registration in this build — nothing to wrap */
        });
    }
  }

  await page.addInitScript(install);
  await page.evaluate(install);
}

/** Tap a recorded notification by its body, once the app has raised it. */
export async function tapNotification(page: Page, body: string): Promise<void> {
  await page.waitForFunction(
    (expected) =>
      (
        window as unknown as {
          __notifications?: Array<{ options?: { body?: string } }>;
        }
      ).__notifications?.some((n) => n.options?.body === expected),
    body,
    { timeout: 20_000, polling: 300 },
  );
  await page.evaluate((expected) => {
    (
      window as unknown as {
        __notifications: Array<{
          options?: { body?: string };
          instance?: { onclick: (() => void) | null };
        }>;
      }
    ).__notifications
      .find((n) => n.options?.body === expected)
      ?.instance?.onclick?.();
  }, body);
}

/**
 * Whether the current history entry is a chat marked as sitting on its room list: the
 * mark the iOS gesture policy reads to keep WebKit's back swipe on.
 */
export function sitsOnList(page: Page): Promise<unknown> {
  return page.evaluate(
    () =>
      (history.state as Record<string, unknown> | null)?.['trinityListBelow'],
  );
}

/** The `global` rules of an `m.push_rules` event, by kind. */
type PushRules = Partial<
  Record<
    'override' | 'underride' | 'content' | 'room' | 'sender',
    Array<{ rule_id?: string; enabled?: boolean }>
  >
>;

/** Wait for the app's sync loop to receive push rules, written elsewhere, that `matches` accepts. */
export async function waitForSyncedPushRules(
  page: Page,
  matches: (rules: PushRules) => boolean | undefined,
): Promise<void> {
  await page.waitForResponse(
    async (response) => {
      if (
        response.request().method() !== 'GET' ||
        !/\/_matrix\/client\/(?:v3|r0)\/sync$/.test(
          new URL(response.url()).pathname,
        ) ||
        !response.ok()
      ) {
        return false;
      }
      const body = (await response.json().catch(() => null)) as {
        account_data?: {
          events?: Array<{ type?: string; content?: { global?: PushRules } }>;
        };
      } | null;
      return !!body?.account_data?.events?.some(
        (event) =>
          event.type === 'm.push_rules' && matches(event.content?.global ?? {}),
      );
    },
    { timeout: 30_000 },
  );
}
