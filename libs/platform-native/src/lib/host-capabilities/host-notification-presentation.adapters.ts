import { Injectable, Provider, inject } from '@angular/core';
import { SwPush } from '@angular/service-worker';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import {
  HOST_NOTIFICATION_PRESENTATION_OPERATION,
  HostCapabilitiesService,
  type HostCapabilitySupport,
  type HostNotificationPresentationOperation,
  type HostOperationOutcome,
} from '@trinity/runtime/host';
import { commonTranslator } from '@trinity/runtime/i18n';
import { encodeRoomSegment } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subject,
  catchError,
  concat,
  defer,
  firstValueFrom,
  from,
  fromEvent,
  map,
  merge,
  of,
  switchMap,
  tap,
} from 'rxjs';
import { fnv1a } from '../fnv1a';
import { SessionStorageService } from '../session-storage.service';
import { getTrinityDesktopBridge } from '../trinity-desktop-bridge';
import { closeWebPushNotification } from '../web-push-subscription.service';

const SILENT_NOTIFICATION_CHANNEL = 'trinity-notifications-silent';
/**
 * App lock's "Hide on the lock screen" on iOS: AppDelegate registers this category at launch
 * with the placeholder "New message", which iOS shows while it hides previews.
 */
export const PRIVATE_NOTIFICATION_CATEGORY = 'trinity.message.private';

const supported = (): HostCapabilitySupport => ({ kind: 'supported' });
const notSupported = (): Extract<
  HostCapabilitySupport,
  { kind: 'unavailable' }
> => ({ kind: 'unavailable', reason: 'not-supported' });
const completed = (): HostOperationOutcome => ({ kind: 'completed' });
const rejected = (code: string): HostOperationOutcome => ({
  kind: 'rejected',
  diagnostic: { code },
});

@Injectable({ providedIn: 'root' })
export class WebNotificationPresentationAdapter implements HostNotificationPresentationOperation {
  private readonly swPush = inject(SwPush, { optional: true });
  private readonly sessions = inject(SessionStorageService);
  /** Shown without a service worker, which keeps no list of its own; by tag. */
  private readonly shown = new Map<
    string,
    { readonly accountId: string; readonly notification: Notification }
  >();
  private readonly notificationActivations = new Subject<{
    readonly accountId: string;
    readonly roomId: string;
    readonly eventId: string;
  }>();

  readonly activated = merge(
    this.notificationActivations,
    this.swPush?.notificationClicks.pipe(
      switchMap(({ notification }) => {
        const destination: unknown = notification.data;
        if (isNotificationDestination(destination)) return of(destination);
        if (!isWebPushDestination(destination)) return EMPTY;
        const { pushTag, roomId, eventId } = destination;
        return this.sessions
          .accountTagged(pushTag)
          .pipe(
            switchMap((accountId) =>
              accountId ? of({ accountId, roomId, eventId }) : EMPTY,
            ),
          );
      }),
    ) ?? EMPTY,
  );

  presentationSupport(): Observable<HostCapabilitySupport> {
    return defer(() =>
      of(typeof Notification === 'undefined' ? notSupported() : supported()),
    );
  }

  requestPermission({
    userActivated,
  }: Parameters<
    HostNotificationPresentationOperation['requestPermission']
  >[0]): Observable<HostOperationOutcome> {
    return defer(() => {
      if (typeof Notification === 'undefined') return of(notSupported());
      if (Notification.permission !== 'default') return of(this.permission());
      if (!userActivated) return this.undecided();
      return from(Notification.requestPermission()).pipe(
        // The answer can read "denied" for a prompt the browser withheld.
        switchMap((answer) =>
          answer === 'granted'
            ? of(completed())
            : Notification.permission === 'default'
              ? this.undecided()
              : of(this.permission()),
        ),
        catchError(() => of(rejected('notification-permission-failed'))),
      );
    });
  }

  private permission(): HostOperationOutcome {
    return Notification.permission === 'granted'
      ? completed()
      : rejected(
          Notification.permission === 'denied'
            ? 'notification-permission-denied'
            : 'notification-permission-undecided',
        );
  }

  /** Undecided now, then each change made in the browser's own settings or for Web Push. */
  private undecided(): Observable<HostOperationOutcome> {
    const changes = defer(() =>
      from(
        navigator.permissions?.query({ name: 'notifications' }) ?? EMPTY,
      ).pipe(switchMap((status) => fromEvent(status, 'change'))),
    ).pipe(
      map(() => this.permission()),
      catchError(() => EMPTY),
    );
    return concat(of(this.permission()), changes);
  }

  present(
    request: Parameters<HostNotificationPresentationOperation['present']>[0],
  ): Observable<HostOperationOutcome> {
    return defer(() => {
      if (
        typeof Notification === 'undefined' ||
        Notification.permission !== 'granted'
      ) {
        return of(notSupported());
      }
      const options: NotificationOptions = {
        body: request.body,
        tag: request.tag,
        silent: request.silent,
        data: {
          ...request.destination,
          // Angular's service worker opens the app for this when no window is left.
          onActionClick: {
            default: {
              operation: 'focusLastFocusedOrOpen',
              url: workspaceUrl(request.destination),
            },
          },
        },
      };
      if (navigator.serviceWorker?.controller) {
        return from(navigator.serviceWorker.ready).pipe(
          switchMap((registration) =>
            from(
              Promise.resolve(
                registration.showNotification(request.title, options),
              ),
            ),
          ),
          // A push for this message may have arrived first and shown the generic one.
          tap(() => void closeWebPushNotification().catch(() => undefined)),
          map(() => completed()),
          catchError(() => this.presentViaConstructor(request, options)),
        );
      }
      return this.presentViaConstructor(request, options);
    });
  }

  withdraw(accountId?: string): Observable<HostOperationOutcome> {
    return defer(async () => {
      for (const [key, shown] of this.shown) {
        if (accountId && shown.accountId !== accountId) continue;
        shown.notification.close();
        this.shown.delete(key);
      }
      const registration = await navigator.serviceWorker?.getRegistration();
      for (const shown of (await registration?.getNotifications()) ?? []) {
        if (!accountId || (await this.belongsTo(accountId, shown.data))) {
          shown.close();
        }
      }
      return completed();
    }).pipe(catchError(() => of(rejected('notification-withdrawal-failed'))));
  }

  /** A push whose tag no account has any more counts too: its account may be the one leaving. */
  private async belongsTo(accountId: string, data: unknown): Promise<boolean> {
    if (isNotificationDestination(data)) return data.accountId === accountId;
    if (!isWebPushDestination(data)) return false;
    const owner = await firstValueFrom(
      this.sessions.accountTagged(data.pushTag),
    );
    return owner === null || owner === accountId;
  }

  private presentViaConstructor(
    request: Parameters<HostNotificationPresentationOperation['present']>[0],
    options: NotificationOptions,
  ): Observable<HostOperationOutcome> {
    try {
      const notification = new Notification(request.title, options);
      const key = request.tag ?? request.destination.eventId;
      this.shown.set(key, {
        accountId: request.destination.accountId,
        notification,
      });
      notification.onclose = () => {
        if (this.shown.get(key)?.notification === notification) {
          this.shown.delete(key);
        }
      };
      notification.onclick = () => {
        this.notificationActivations.next(request.destination);
        notification.close();
      };
      return of(completed());
    } catch {
      return of(rejected('notification-presentation-failed'));
    }
  }
}

/** Relative, so the service worker resolves it against the path the app is served from. */
function workspaceUrl({
  accountId,
  roomId,
  eventId,
}: Parameters<
  HostNotificationPresentationOperation['present']
>[0]['destination']): string {
  const account = `account=${encodeURIComponent(accountId)}`;
  // An invitation carries no event ID, and its room can't be opened: it is in the room list.
  return eventId.startsWith('$')
    ? `rooms/${encodeRoomSegment(roomId)}?${account}&event=${encodeURIComponent(eventId)}`
    : `rooms?${account}`;
}

@Injectable({ providedIn: 'root' })
export class CapacitorNotificationPresentationAdapter implements HostNotificationPresentationOperation {
  private readonly translate = commonTranslator();

  readonly activated = new Observable<{
    readonly accountId: string;
    readonly roomId: string;
    readonly eventId: string;
  }>((subscriber) => {
    if (!this.notificationsAvailable()) {
      subscriber.complete();
      return;
    }
    let handle: PluginListenerHandle | undefined;
    let cancelled = false;
    void LocalNotifications.addListener(
      'localNotificationActionPerformed',
      ({ notification }) => {
        if (isNotificationDestination(notification.extra)) {
          subscriber.next(notification.extra);
        }
      },
    )
      .then((value) => {
        handle = value;
        if (cancelled) void value.remove().catch(() => undefined);
      })
      .catch((error: unknown) => {
        if (!cancelled) subscriber.error(error);
      });
    return () => {
      cancelled = true;
      if (handle) void handle.remove().catch(() => undefined);
    };
  });

  presentationSupport(): Observable<HostCapabilitySupport> {
    return defer(() =>
      of(this.notificationsAvailable() ? supported() : notSupported()),
    );
  }

  requestPermission(): Observable<HostOperationOutcome> {
    return defer(() => {
      if (!this.notificationsAvailable()) return of(notSupported());
      return from(LocalNotifications.checkPermissions()).pipe(
        switchMap(({ display }) =>
          display === 'granted'
            ? of(completed())
            : from(LocalNotifications.requestPermissions()).pipe(
                map((permission) =>
                  permission.display === 'granted'
                    ? completed()
                    : rejected('notification-permission-denied'),
                ),
              ),
        ),
        catchError(() => of(rejected('notification-permission-failed'))),
      );
    });
  }

  present(
    request: Parameters<HostNotificationPresentationOperation['present']>[0],
  ): Observable<HostOperationOutcome> {
    return defer(() => {
      if (!this.notificationsAvailable()) return of(notSupported());
      const prepareSilentChannel =
        request.silent === true && Capacitor.getPlatform() === 'android'
          ? from(
              LocalNotifications.createChannel({
                id: SILENT_NOTIFICATION_CHANNEL,
                name: this.translate('notification.silentChannel.name'),
                description: this.translate(
                  'notification.silentChannel.description',
                ),
                importance: 3,
                vibration: false,
              }),
            )
          : of(void 0);
      return prepareSilentChannel.pipe(
        switchMap(() =>
          from(
            LocalNotifications.schedule({
              notifications: [
                {
                  id: notificationId(request),
                  // Always hide: iOS and Android show the app's name themselves.
                  title: request.generic ? '' : request.title,
                  body: request.body,
                  extra: request.destination,
                  threadIdentifier: request.tag,
                  group: request.tag,
                  autoCancel: true,
                  foreground: true,
                  isExactNotification: false,
                  // Android's LocalNotifications already posts VISIBILITY_PRIVATE.
                  ...(request.hideOnLockScreen &&
                  Capacitor.getPlatform() === 'ios'
                    ? { actionTypeId: PRIVATE_NOTIFICATION_CATEGORY }
                    : {}),
                  ...(request.silent
                    ? Capacitor.getPlatform() === 'android'
                      ? { channelId: SILENT_NOTIFICATION_CHANNEL }
                      : {}
                    : { sound: 'default' }),
                },
              ],
            }),
          ),
        ),
        map(() => completed()),
        catchError(() => of(rejected('notification-presentation-failed'))),
      );
    });
  }

  withdraw(accountId?: string): Observable<HostOperationOutcome> {
    return defer(async () => {
      if (!this.notificationsAvailable()) return notSupported();
      if (!accountId) {
        await LocalNotifications.removeAllDeliveredNotifications();
        return completed();
      }
      const { notifications } =
        await LocalNotifications.getDeliveredNotifications();
      // iOS reports the destination and Android only the group, which starts with the account.
      // A native renderer's push has neither.
      const ids = notifications
        .filter(
          ({ extra, group }) =>
            extra?.accountId === accountId ||
            group?.startsWith(`${accountId} `),
        )
        .map(({ id }) => id);
      await LocalNotifications.removeDeliveredNotificationsById({ ids });
      return completed();
    }).pipe(catchError(() => of(rejected('notification-withdrawal-failed'))));
  }

  private notificationsAvailable(): boolean {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.isPluginAvailable('LocalNotifications')
    );
  }
}

/** Stable signed-31-bit identifier for replacement/click round-trips on Android. */
function notificationId(
  request: Parameters<HostNotificationPresentationOperation['present']>[0],
): number {
  const key = `${request.tag ?? ''}\u0000${request.destination.eventId}`;
  return fnv1a(key) & 0x7fffffff || 1;
}

@Injectable({ providedIn: 'root' })
export class ElectronNotificationPresentationAdapter implements HostNotificationPresentationOperation {
  private readonly capabilities = inject(HostCapabilitiesService);

  readonly activated = defer(() => this.presentationSupport()).pipe(
    switchMap((support) =>
      support.kind === 'supported'
        ? new Observable<{
            readonly accountId: string;
            readonly roomId: string;
            readonly eventId: string;
          }>((subscriber) =>
            getTrinityDesktopBridge()?.capabilities.notificationPresentation.subscribeClicks(
              (destination) => subscriber.next(destination),
            ),
          )
        : EMPTY,
    ),
  );

  presentationSupport(): Observable<HostCapabilitySupport> {
    return defer(() => this.capabilities.manifest()).pipe(
      map((manifest) => manifest.operations['notification-presentation']),
    );
  }

  requestPermission(): Observable<HostOperationOutcome> {
    return this.presentationSupport().pipe(
      map((support) => (support.kind === 'supported' ? completed() : support)),
    );
  }

  present(
    request: Parameters<HostNotificationPresentationOperation['present']>[0],
  ): Observable<HostOperationOutcome> {
    return this.presentationSupport().pipe(
      switchMap((support) => {
        if (support.kind === 'unavailable') return of(support);
        const bridge = getTrinityDesktopBridge();
        if (!bridge) return of(notSupported());
        return from(
          bridge.capabilities.notificationPresentation.present(request),
        ).pipe(
          map(normalizeElectronNotificationOutcome),
          catchError(() => of(rejected('notification-presentation-failed'))),
        );
      }),
    );
  }

  withdraw(accountId?: string): Observable<HostOperationOutcome> {
    return defer(async () => {
      const bridge = getTrinityDesktopBridge();
      return bridge
        ? normalizeElectronNotificationOutcome(
            await bridge.capabilities.notificationPresentation.withdraw(
              accountId,
            ),
          )
        : notSupported();
    }).pipe(catchError(() => of(rejected('notification-withdrawal-failed'))));
  }
}

function normalizeElectronNotificationOutcome(
  value: unknown,
): HostOperationOutcome {
  if (!value || typeof value !== 'object') {
    return rejected('electron-malformed-notification-response');
  }
  const outcome = value as { kind?: unknown; reason?: unknown };
  if (outcome.kind === 'completed') return completed();
  if (
    outcome.kind === 'unavailable' &&
    ['not-supported', 'not-implemented', 'host-rejected'].includes(
      String(outcome.reason),
    )
  ) {
    return {
      kind: 'unavailable',
      reason: outcome.reason as Extract<
        HostOperationOutcome,
        { kind: 'unavailable' }
      >['reason'],
    };
  }
  return rejected('notification-presentation-failed');
}

function isNotificationDestination(value: unknown): value is {
  readonly accountId: string;
  readonly roomId: string;
  readonly eventId: string;
} {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['accountId'] === 'string' &&
    typeof candidate['roomId'] === 'string' &&
    typeof candidate['eventId'] === 'string'
  );
}

/** What push-worker.js keeps in its notification: it can't tell whose push tag that is. */
function isWebPushDestination(value: unknown): value is {
  readonly pushTag: string;
  readonly roomId: string;
  readonly eventId: string;
} {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['pushTag'] === 'string' &&
    typeof candidate['roomId'] === 'string' &&
    typeof candidate['eventId'] === 'string'
  );
}

function selectedNotificationPresentationAdapter(): HostNotificationPresentationOperation {
  if (getTrinityDesktopBridge()) {
    return inject(ElectronNotificationPresentationAdapter);
  }
  return Capacitor.isNativePlatform()
    ? inject(CapacitorNotificationPresentationAdapter)
    : inject(WebNotificationPresentationAdapter);
}

export function notificationPresentationProvider(): Provider {
  return {
    provide: HOST_NOTIFICATION_PRESENTATION_OPERATION,
    useFactory: selectedNotificationPresentationAdapter,
  };
}
