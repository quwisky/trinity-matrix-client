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
const DEFAULT_SETTINGS = {
  title: 'New message',
  unread: '{count} unread',
  alwaysShow: false,
};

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
      alwaysShow: stored?.alwaysShow === true,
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
  // A visible window shows this message itself. WebKit counts every push without a
  // notification against the subscription, so there the page sets `alwaysShow`.
  if (
    !settings.alwaysShow &&
    windows.some((client) => client.visibilityState === 'visible')
  ) {
    return;
  }

  const roomId = text(payload.room_id);
  const eventId = text(payload.event_id);
  const accountId = text(payload.trinity_user_id);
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
      // The destination a running app opens (isNotificationDestination); ids only.
      ...(roomId && eventId && accountId ? { accountId, roomId, eventId } : {}),
      onActionClick: {
        default: {
          operation: 'focusLastFocusedOrOpen',
          url: roomId ? `rooms/${roomSegment(roomId)}` : '',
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
