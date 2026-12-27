// Service worker for builds with Web Push: Angular's worker plus a `push` handler.
//
// It holds no access token and no keys and makes no request, so it cannot know what a
// message says. Every push shows the same generic notification; the click is left to
// Angular's `notificationclick` handler, which reads `data.onActionClick`.
'use strict';

/** One tag, so a second push replaces the first instead of stacking. */
const PUSH_TAG = 'trinity-web-push';
/** Written by the page (WebPushSubscriptionService), which can translate and this cannot. */
const SETTINGS_CACHE = 'trinity-web-push';
const SETTINGS_URL = '/trinity-web-push-settings';
const DEFAULT_SETTINGS = { title: 'New message', unread: '{count} unread' };
// WebKit ends a subscription after a few pushes that showed nothing, and documents no
// exception for a visible window. Chromium also says AppleWebKit, but with Chrome/.
const ALWAYS_SHOW =
  self.navigator.userAgent.includes('AppleWebKit') &&
  !self.navigator.userAgent.includes('Chrome/');

function text(value) {
  return typeof value === 'string' && value ? value : null;
}

async function readSettings() {
  try {
    const cache = await caches.open(SETTINGS_CACHE);
    const stored = await (await cache.match(SETTINGS_URL))?.json();
    return {
      title: text(stored?.title) ?? DEFAULT_SETTINGS.title,
      unread: text(stored?.unread) ?? DEFAULT_SETTINGS.unread,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Same encoding as `encodeRoomSegment` in libs/util/matrix: the app's `/rooms/<segment>`. */
function roomSegment(roomId) {
  let binary = '';
  for (const byte of new TextEncoder().encode(roomId)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** The notification the page itself showed for `eventId`, when it can be replaced in place. */
function pageNotificationFor(notifications, eventId) {
  if (!eventId) return null;
  return (
    notifications.find(
      (shown) =>
        shown.tag && shown.tag !== PUSH_TAG && shown.data?.eventId === eventId,
    ) ?? null
  );
}

async function showPush(event) {
  let payload = null;
  try {
    payload = event.data?.json();
  } catch {
    // Not JSON: still a push, so the generic notification is still owed.
  }
  if (!payload || typeof payload !== 'object') payload = {};

  const settings = await readSettings();
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  // A visible window shows this message itself.
  if (
    !ALWAYS_SHOW &&
    windows.some((client) => client.visibilityState === 'visible')
  ) {
    return;
  }

  const roomId = text(payload.room_id);
  const eventId = text(payload.event_id);
  const shown = pageNotificationFor(
    await self.registration.getNotifications(),
    eventId,
  );
  if (shown) {
    // A running, hidden window already notified for this event. Whether that satisfies a
    // browser's rule that every push shows a notification is not documented alike, so the
    // same notification is shown again in its place, silently: no second one appears.
    await self.registration.showNotification(shown.title, {
      body: shown.body,
      icon: shown.icon,
      tag: shown.tag,
      data: shown.data,
      renotify: false,
      silent: true,
    });
    return;
  }
  // The account's push tag, despite the field's name. Only the page can tell whose it is:
  // it holds the accounts, and opens no room for a tag none of them has.
  const pushTag = text(payload.trinity_user_id);
  const unread =
    Number.isInteger(payload.unread) && payload.unread > 0
      ? payload.unread
      : null;

  await self.registration.showNotification(settings.title, {
    ...(unread === null
      ? {}
      : { body: settings.unread.replace('{count}', String(unread)) }),
    icon: 'assets/icon/icon-192.png',
    tag: PUSH_TAG,
    renotify: true,
    data: {
      // The destination a running app opens (isWebPushDestination); ids only.
      ...(roomId && eventId && pushTag ? { pushTag, roomId, eventId } : {}),
      onActionClick: {
        default: {
          operation: 'focusLastFocusedOrOpen',
          // Read by pushAccountGuard.
          url:
            roomId && pushTag
              ? `rooms/${roomSegment(roomId)}?push=${encodeURIComponent(pushTag)}`
              : '',
        },
      },
    },
  });
}

// Added before Angular's listener and stops it: Angular would show a payload's own
// `notification` object as it is, text included.
self.addEventListener('push', (event) => {
  event.stopImmediatePropagation();
  event.waitUntil(showPush(event));
});

importScripts('./ngsw-worker.js');
